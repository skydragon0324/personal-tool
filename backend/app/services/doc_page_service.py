"""Pages of a document: the page tree, saving content, version history and synced blocks.

A page's content is kept twice: as a shared document for live editing, and as a cleaned copy for
everything else. `_save_page` and `save_live_page` are the only ways to change it, and both update
both. Every change locks the document first.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, defer

from app.models import (
    Doc,
    DocPage,
    DocPageContributor,
    DocPageRevision,
    DocPageState,
    User,
)
from app.schemas.doc import (
    DocConflictCopy,
    DocContributor,
    DocDetail,
    DocPageCreate,
    DocPageMove,
    DocPageMoveToDoc,
    DocPageRead,
    DocPageSettings,
    DocPageUpdate,
    DocRevisionRead,
    DocRevisionRestore,
    DocRevisionSummary,
    DocTypography,
    PageFromTemplate,
    SyncedBlockCreate,
)
from app.services import doc_live
from app.services.doc_access import (
    can_edit_page,
    doc_roles,
    get_doc_for_user,
    get_page_for_user,
)
from app.services.doc_content import (
    clean_doc_content,
    doc_text,
    needs_format,
    referenced_task_ids,
    validate_doc_content,
)
from app.services.doc_file_service import (
    cover_attachment_id,
    is_image_type,
    is_in_doc,
    share_files_with,
)
from app.services.doc_link_service import sync_task_links
from app.services.doc_service import copy_into_doc, copy_title, get_template, read_doc_detail
from app.services.doc_state import (
    change_state,
    merge_states,
    new_state,
    read_state,
    same_content,
)
from app.services.task_serializers import with_current_attachment_urls

# Autosaves by one person within this time share a history entry, so the history stays readable.
REVISION_WINDOW = timedelta(minutes=5)
# The same for live editing, where an entry can have several authors. It is shorter, so that less
# of one person's work shares an entry with someone else's changes to it.
LIVE_REVISION_WINDOW = timedelta(minutes=2)

Pages = dict[uuid.UUID | None, list[DocPage]]


def _touch(doc: Doc) -> None:
    doc.updated_at = datetime.now(UTC)


def _names(db: Session, user_ids: Iterable[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    wanted = {user_id for user_id in user_ids if user_id is not None}
    if not wanted:
        return {}
    return {
        user_id: name
        for user_id, name in db.execute(
            select(User.id, User.display_name).where(User.id.in_(wanted))
        ).all()
    }


def _read_page(db: Session, user_id: uuid.UUID, page: DocPage, doc: Doc) -> DocPageRead:
    role = doc_roles(db, [doc], user_id)[doc.id]
    contributors = db.execute(
        select(User.id, User.display_name)
        .join(DocPageContributor, DocPageContributor.user_id == User.id)
        .where(DocPageContributor.page_id == page.id)
        .order_by(DocPageContributor.edited_at.desc(), User.id)
    ).all()
    names = _names(db, [page.updated_by_user_id, page.created_by_user_id])
    return DocPageRead(
        id=page.id,
        doc_id=page.doc_id,
        parent_page_id=page.parent_page_id,
        position=page.position,
        title=page.title,
        icon=page.icon,
        is_protected=page.protected_at is not None,
        version=page.version,
        kind=page.kind,
        home_page_id=page.home_page_id,
        subtitle=page.subtitle,
        cover=page.cover,
        style=page.style or {},
        format_version=page.format_version,
        content=with_current_attachment_urls(page.content),
        role=role,
        can_edit=can_edit_page(doc, page, role),
        author_name=names.get(page.created_by_user_id) if page.created_by_user_id else None,
        contributors=[DocContributor(id=id_, display_name=name) for id_, name in contributors],
        updated_by_name=names.get(page.updated_by_user_id) if page.updated_by_user_id else None,
        created_at=page.created_at,
        updated_at=page.updated_at,
    )


def _page_not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found")


def _require_page(page: DocPage) -> None:
    """Synced blocks are not in the page tree."""
    if page.kind != "page":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="This can only be done with a page",
        )


# The page tree


def _load_tree(db: Session, doc_id: uuid.UUID) -> Pages:
    """A document's pages (without their content) in order, grouped by parent."""
    pages = db.scalars(
        select(DocPage)
        .where(DocPage.doc_id == doc_id, DocPage.kind == "page")
        .options(defer(DocPage.content), defer(DocPage.content_text))
        .order_by(DocPage.position, DocPage.created_at, DocPage.id)
        .execution_options(populate_existing=True)
    ).all()
    tree: Pages = defaultdict(list)
    for page in pages:
        tree[page.parent_page_id].append(page)
    return tree


def _renumber(siblings: Iterable[DocPage]) -> None:
    for position, page in enumerate(siblings):
        if page.position != position:
            page.position = position


def _subtree_ids(tree: Pages, page_id: uuid.UUID) -> set[uuid.UUID]:
    """A page and everything below it."""
    found: set[uuid.UUID] = set()
    stack = [page_id]
    while stack:
        current = stack.pop()
        if current in found:
            continue
        found.add(current)
        stack.extend(child.id for child in tree.get(current, []))
    return found


def _load_pages(db: Session, page_ids: set[uuid.UUID]) -> list[DocPage]:
    return list(
        db.scalars(
            select(DocPage).where(DocPage.id.in_(page_ids)).execution_options(populate_existing=True)
        ).all()
    )


def _require_parent(tree: Pages, parent_id: uuid.UUID | None) -> None:
    if parent_id is not None and not any(
        page.id == parent_id for pages in tree.values() for page in pages
    ):
        raise _page_not_found()


def _require_none_protected(pages: Iterable[DocPage]) -> None:
    if any(page.protected_at is not None for page in pages):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This page is protected. Someone who manages the document can turn this off.",
        )


def _new_revision(
    page: DocPage,
    user_id: uuid.UUID,
    kind: Literal["created", "edit", "restore"],
    now: datetime,
    contributors: Iterable[uuid.UUID] = (),
) -> DocPageRevision:
    return DocPageRevision(
        page_id=page.id,
        version=page.version,
        kind=kind,
        title=page.title,
        content=page.content,
        user_id=user_id,
        contributor_ids=sorted({str(user_id), *(str(item) for item in contributors)}),
        created_at=now,
        updated_at=now,
    )


def _add_contributors(
    db: Session, page_id: uuid.UUID, user_ids: Iterable[uuid.UUID], now: datetime
) -> None:
    for user_id in user_ids:
        db.execute(
            insert(DocPageContributor)
            .values(page_id=page_id, user_id=user_id, edited_at=now)
            .on_conflict_do_update(
                index_elements=["page_id", "user_id"], set_={"edited_at": now}
            )
        )


def add_page(
    db: Session,
    user_id: uuid.UUID,
    doc_id: uuid.UUID,
    title: str,
    parent_page_id: uuid.UUID | None,
    *,
    position: int,
    content: dict[str, Any] | None = None,
    like: DocPage | None = None,
    kind: Literal["page", "synced"] = "page",
    home_page_id: uuid.UUID | None = None,
) -> DocPage:
    """Add a page and the first entry in its history. `like` is a page whose look to copy.

    Caller commits.
    """
    now = datetime.now(UTC)
    page = DocPage(
        id=uuid.uuid4(),
        doc_id=doc_id,
        parent_page_id=parent_page_id,
        kind=kind,
        home_page_id=home_page_id,
        position=position,
        title=title,
        subtitle=like.subtitle if like else "",
        icon=like.icon if like else None,
        cover=like.cover if like else None,
        style=dict(like.style or {}) if like else {},
        content=content,
        content_text=doc_text(content),
        format_version=needs_format(content),
        version=1,
        created_by_user_id=user_id,
        updated_by_user_id=user_id,
        created_at=now,
        updated_at=now,
    )
    db.add(page)
    db.flush()
    db.add(_new_revision(page, user_id, "created", now))
    _add_contributors(db, page.id, [user_id], now)
    sync_task_links(db, {user_id}, page.id, referenced_task_ids(content))
    return page


def copy_pages(
    db: Session,
    user_id: uuid.UUID,
    doc_id: uuid.UUID,
    pages: list[DocPage],
    contents: dict[uuid.UUID, dict[str, Any] | None],
) -> dict[uuid.UUID, DocPage]:
    """Copy pages into a document, keeping their tree and look. Returns the copies by original id.

    Synced blocks in the copies stay linked to the same source. A page whose parent is not being
    copied goes to the top level.
    """
    copies = {
        page.id: add_page(
            db,
            user_id,
            doc_id,
            page.title,
            None,
            position=page.position,
            content=contents[page.id],
            like=page,
        )
        for page in pages
    }
    for page in pages:
        parent = copies.get(page.parent_page_id) if page.parent_page_id else None
        copies[page.id].parent_page_id = parent.id if parent else None
    db.flush()
    return copies


def create_page(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocPageCreate
) -> DocPageRead:
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True, lock=True)
    validate_doc_content(payload.content)
    tree = _load_tree(db, doc.id)
    _require_parent(tree, payload.parent_page_id)
    siblings = tree.get(payload.parent_page_id, [])
    _renumber(siblings)
    page = add_page(
        db,
        user_id,
        doc.id,
        payload.title,
        payload.parent_page_id,
        position=len(siblings),
        content=payload.content,
    )
    _touch(doc)
    db.commit()
    db.refresh(page)
    return _read_page(db, user_id, page, doc)


def get_page(db: Session, user_id: uuid.UUID, page_id: uuid.UUID) -> DocPageRead:
    page, doc = get_page_for_user(db, user_id, page_id)
    return _read_page(db, user_id, page, doc)


def move_page(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocPageMove
) -> DocDetail:
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_page(page)
    tree = _load_tree(db, doc.id)
    target = payload.parent_page_id
    if target is not None and target in _subtree_ids(tree, page.id):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A page cannot be moved inside itself or its subpages",
        )
    _require_parent(tree, target)
    _renumber(item for item in tree.get(page.parent_page_id, []) if item.id != page.id)
    siblings = [item for item in tree.get(target, []) if item.id != page.id]
    siblings.insert(min(payload.position, len(siblings)), page)
    page.parent_page_id = target
    _renumber(siblings)
    _touch(doc)
    db.commit()
    return read_doc_detail(db, user_id, doc)


def move_page_to_doc(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocPageMoveToDoc
) -> DocDetail:
    """Move a page and its subpages to the end of another document. Needs edit access to both.

    Page ids do not change, so links, comments, history and task links keep working, and people
    editing a page live stay connected if they can also edit the new document.
    """
    first, _doc = get_page_for_user(db, user_id, page_id)
    _require_page(first)
    if first.doc_id == payload.doc_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The page is already in this document",
        )
    # Always lock in the same order, so two moves in opposite directions cannot block each other.
    for doc_id in sorted([first.doc_id, payload.doc_id], key=str):
        get_doc_for_user(db, user_id, doc_id, edit=True, lock=True)
    page, source = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    target, _role = get_doc_for_user(db, user_id, payload.doc_id, edit=True, lock=True)
    tree = _load_tree(db, source.id)
    target_tree = _load_tree(db, target.id)
    _require_parent(target_tree, payload.parent_page_id)
    moved_ids = _subtree_ids(tree, page.id)
    if len(moved_ids) >= sum(len(pages) for pages in tree.values()):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A document must keep at least one page",
        )
    # The content of synced blocks made on these pages moves with them.
    moved_ids |= set(
        db.scalars(
            select(DocPage.id).where(
                DocPage.doc_id == source.id,
                DocPage.kind == "synced",
                DocPage.home_page_id.in_(moved_ids),
            )
        ).all()
    )
    moved = _load_pages(db, moved_ids)
    _require_none_protected(moved)
    share_files_with(db, source.id, target.id, moved)
    _renumber(item for item in tree.get(page.parent_page_id, []) if item.id != page.id)
    for item in moved:
        item.doc_id = target.id
    page.parent_page_id = payload.parent_page_id
    page.position = len(target_tree.get(payload.parent_page_id, []))
    _touch(source)
    _touch(target)
    db.commit()
    for item_id in moved_ids:
        doc_live.page_changed(item_id)
    return read_doc_detail(db, user_id, target)


def duplicate_page(db: Session, user_id: uuid.UUID, page_id: uuid.UUID) -> DocPageRead:
    """Copy a page and its subpages, right after the original. Comments and history are not copied."""
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_page(page)
    tree = _load_tree(db, doc.id)
    originals = _load_pages(db, _subtree_ids(tree, page.id))
    copies = copy_pages(
        db, user_id, doc.id, originals, {item.id: item.content for item in originals}
    )
    copy = copies[page.id]
    copy.parent_page_id = page.parent_page_id
    copy.title = copy_title(page.title)
    # Keep the first history entry the same as the page.
    created = db.scalar(select(DocPageRevision).where(DocPageRevision.page_id == copy.id))
    assert created is not None
    created.title = copy.title

    siblings: list[DocPage] = []
    for item in tree.get(page.parent_page_id, []):
        siblings.append(item)
        if item.id == page.id:
            siblings.append(copy)
    _renumber(siblings)
    _touch(doc)
    db.commit()
    db.refresh(copy)
    return _read_page(db, user_id, copy, doc)


def delete_page(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, children: Literal["move", "delete"]
) -> DocDetail:
    """Permanently delete a page with its comments and history.

    Its subpages either take its place ("move") or are deleted too ("delete"). Synced blocks made
    on it are kept, because other pages may use them.
    """
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_page(page)
    tree = _load_tree(db, doc.id)
    total = sum(len(pages) for pages in tree.values())
    removed = _subtree_ids(tree, page.id) if children == "delete" else {page.id}
    if len(removed) >= total:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A document must keep at least one page",
        )
    _require_none_protected(
        item for pages in tree.values() for item in pages if item.id in removed
    )
    siblings: list[DocPage] = []
    for item in tree.get(page.parent_page_id, []):
        if item.id != page.id:
            siblings.append(item)
        elif children == "move":
            for child in tree.get(page.id, []):
                child.parent_page_id = page.parent_page_id
                siblings.append(child)
    _renumber(siblings)
    # Move the subpages before the delete, which would otherwise delete them too.
    db.flush()
    db.delete(page)
    _touch(doc)
    db.commit()
    for item_id in removed:
        doc_live.page_changed(item_id)
    return read_doc_detail(db, user_id, doc)


def add_from_template(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: PageFromTemplate
) -> DocPageRead:
    """Add copies of a template's pages to a document. Returns the first one."""
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True, lock=True)
    template = get_template(db, user_id, payload.template_id)
    tree = _load_tree(db, doc.id)
    _require_parent(tree, payload.parent_page_id)
    siblings = tree.get(payload.parent_page_id, [])
    _renumber(siblings)
    copies = copy_into_doc(db, user_id, template, doc.id)
    added = sorted(
        (page for page in copies if page.parent_page_id is None), key=lambda page: page.position
    )
    for offset, page in enumerate(added):
        page.parent_page_id = payload.parent_page_id
        page.position = len(siblings) + offset
    _touch(doc)
    db.commit()
    db.refresh(added[0])
    return _read_page(db, user_id, added[0], doc)


# How pages look


def update_settings(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocPageSettings
) -> DocPageRead:
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_page(page)
    changed = payload.model_fields_set
    if "icon" in changed:
        page.icon = payload.icon
    if "cover" in changed:
        attachment_id = cover_attachment_id(payload.cover)
        if payload.cover and payload.cover.startswith("attachment:"):
            image = is_in_doc(db, doc.id, attachment_id) if attachment_id else None
            if image is None or not is_image_type(image.content_type):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Choose a color or an image from this document as the cover",
                )
        page.cover = payload.cover
    if payload.style is not None:
        page.style = {**(page.style or {}), **payload.style.model_dump(exclude_unset=True)}
    _touch(doc)
    db.commit()
    db.refresh(page)
    return _read_page(db, user_id, page, doc)


def apply_typography(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocTypography
) -> DocDetail:
    """Give every page the same font and size. Page width is not typography, so it stays the same.

    Protected pages are not changed.
    """
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True, lock=True)
    for page in db.scalars(
        select(DocPage)
        .where(DocPage.doc_id == doc.id, DocPage.kind == "page", DocPage.protected_at.is_(None))
        .execution_options(populate_existing=True)
    ).all():
        page.style = {**(page.style or {}), **payload.model_dump()}
    _touch(doc)
    db.commit()
    return read_doc_detail(db, user_id, doc)


def set_page_protected(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, protected: bool
) -> DocPageRead:
    """Stop or allow changes to this page. Its subpages have their own setting."""
    page, doc = get_page_for_user(db, user_id, page_id, manage=True, lock=True)
    _require_page(page)
    page.protected_at = (page.protected_at or datetime.now(UTC)) if protected else None
    db.commit()
    doc_live.page_changed(page.id)
    db.refresh(page)
    return _read_page(db, user_id, page, doc)


# Synced blocks


def create_synced_block(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: SyncedBlockCreate
) -> DocPageRead:
    """Make a synced block from content on this page. Pages can then show it by its id."""
    home, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_page(home)
    validate_doc_content(payload.content, synced=True)
    block = add_page(
        db,
        user_id,
        doc.id,
        home.title,
        None,
        position=0,
        content=payload.content,
        kind="synced",
        home_page_id=home.id,
    )
    db.commit()
    db.refresh(block)
    return _read_page(db, user_id, block, doc)


# Saving


def _latest_revision(db: Session, page_id: uuid.UUID) -> DocPageRevision | None:
    return db.scalar(
        select(DocPageRevision)
        .where(DocPageRevision.page_id == page_id, DocPageRevision.kind != "conflict")
        .order_by(DocPageRevision.version.desc(), DocPageRevision.created_at.desc())
        .limit(1)
    )


def _record_edit(
    db: Session,
    page: DocPage,
    user_id: uuid.UUID,
    now: datetime,
    *,
    separate: bool = False,
    live_editors: set[uuid.UUID] | None = None,
) -> None:
    latest = _latest_revision(db, page.id)
    if live_editors is None:
        shares_entry = latest is not None and latest.user_id == user_id
        window = REVISION_WINDOW
    else:
        shares_entry = latest is not None
        window = LIVE_REVISION_WINDOW
    editors = live_editors or {user_id}
    if (
        not separate
        and latest is not None
        and shares_entry
        and latest.kind == "edit"
        and now - latest.created_at < window
    ):
        latest.version = page.version
        latest.title = page.title
        latest.content = page.content
        latest.user_id = user_id
        latest.contributor_ids = sorted(
            {*(latest.contributor_ids or []), *(str(editor) for editor in editors)}
        )
        latest.updated_at = now
    else:
        db.add(_new_revision(page, user_id, "edit", now, editors))


def _require_version(page: DocPage, expected: int) -> None:
    if page.version != expected:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This page was changed somewhere else",
        )


def _set_copy(
    db: Session, page: DocPage, editors: set[uuid.UUID], content: dict[str, Any] | None
) -> None:
    """Change the cleaned copy of the content, and everything made from it."""
    page.content = content
    page.content_text = doc_text(content)
    page.format_version = needs_format(content)
    sync_task_links(db, editors, page.id, referenced_task_ids(content))


def _finish_change(
    db: Session, page: DocPage, doc: Doc, user_id: uuid.UUID, editors: set[uuid.UUID]
) -> datetime:
    now = datetime.now(UTC)
    page.version += 1
    page.updated_by_user_id = user_id
    page.updated_at = now
    _add_contributors(db, page.id, editors, now)
    _touch(doc)
    return now


def _locked_state(db: Session, page_id: uuid.UUID) -> DocPageState | None:
    return db.scalar(
        select(DocPageState)
        .where(DocPageState.page_id == page_id)
        .execution_options(populate_existing=True)
    )


def _update_state(db: Session, page: DocPage) -> None:
    """Bring the shared document in line with the page, if it has been edited live before."""
    row = _locked_state(db, page.id)
    if row is None:
        return
    row.state = change_state(
        row.state, title=page.title, subtitle=page.subtitle, content=page.content
    )
    row.revision += 1
    row.updated_at = datetime.now(UTC)


def update_page(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocPageUpdate
) -> DocPageRead:
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_version(page, payload.expected_version)
    changed = payload.model_fields_set & {"title", "subtitle", "content"}
    if not changed:
        return _read_page(db, user_id, page, doc)
    if "content" in changed:
        if payload.format_version < page.format_version:
            # An app version that does not know the newer blocks would remove them.
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Reload the app to edit this page. It uses newer features.",
            )
        validate_doc_content(payload.content, synced=page.kind == "synced")
        _set_copy(db, page, {user_id}, payload.content)
    if "title" in changed and payload.title is not None:
        page.title = payload.title
    if "subtitle" in changed and payload.subtitle is not None:
        page.subtitle = payload.subtitle.strip()
    _update_state(db, page)
    now = _finish_change(db, page, doc, user_id, {user_id})
    _record_edit(db, page, user_id, now, separate=payload.new_revision)
    db.commit()
    doc_live.page_changed(page.id)
    db.refresh(page)
    return _read_page(db, user_id, page, doc)


@dataclass(frozen=True)
class SavedState:
    """A page's shared document, as it is in the database."""

    state: bytes
    revision: int
    # The state has edits that were not in the one that was saved.
    has_other_edits: bool


def load_live_state(db: Session, page_id: uuid.UUID) -> SavedState | None:
    """The page's shared document, made from its content if this is the first time.

    Only the server makes it, under the document's lock. If each browser made its own, merging them
    would repeat all the content. The caller checks access. None if the page is gone.
    """
    locked = _lock_page(db, page_id)
    if locked is None:
        return None
    page, _doc = locked
    row = _locked_state(db, page_id)
    if row is None:
        row = DocPageState(
            page_id=page_id,
            state=new_state(page.title, page.subtitle, page.content),
            revision=1,
        )
        db.add(row)
    saved = SavedState(row.state, row.revision, has_other_edits=False)
    db.commit()
    return saved


def _lock_page(db: Session, page_id: uuid.UUID) -> tuple[DocPage, Doc] | None:
    """Lock the page's document, even if the page moves to another one while waiting."""
    while True:
        doc_id = db.scalar(select(DocPage.doc_id).where(DocPage.id == page_id))
        if doc_id is None:
            return None
        doc = db.scalar(
            select(Doc)
            .where(Doc.id == doc_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        page = db.scalar(
            select(DocPage).where(DocPage.id == page_id).execution_options(populate_existing=True)
        )
        if doc is None or page is None:
            db.rollback()
            return None
        if page.doc_id == doc.id:
            return page, doc
        db.rollback()


def save_live_page(
    db: Session,
    page_id: uuid.UUID,
    state: bytes,
    revision: int,
    editors: list[uuid.UUID],
) -> SavedState | None:
    """Save a live session's shared document, and update the page from it.

    `revision` is the saved revision the session last had. If something else has saved since, such
    as another server process, both sets of edits are merged. `editors` are the people whose edits
    are new, oldest first. Their access was checked when each edit arrived. None if the page is gone.
    """
    locked = _lock_page(db, page_id)
    if locked is None:
        return None
    page, doc = locked
    row = _locked_state(db, page_id)
    other = row is not None and row.revision != revision
    merged = merge_states(row.state, state) if row is not None and other else state
    now = datetime.now(UTC)
    if row is None:
        row = DocPageState(page_id=page_id, state=merged, revision=revision + 1)
        db.add(row)
    elif row.state != merged:
        row.state = merged
        row.revision += 1
        row.updated_at = now

    current = read_state(merged)
    content = clean_doc_content(current.content, synced=page.kind == "synced")
    # A page always has a title. While it is empty, everything else shows the previous one.
    title = " ".join(current.title.split())[:160] or page.title
    subtitle = " ".join(current.subtitle.split())[:300]
    content_changed = not same_content(content, page.content)
    if content_changed or title != page.title or subtitle != page.subtitle:
        user_id = editors[-1] if editors else page.updated_by_user_id
        people = set(editors)
        page.title = title
        page.subtitle = subtitle
        if content_changed:
            _set_copy(db, page, people, content)
        if user_id is not None:
            changed_at = _finish_change(db, page, doc, user_id, people)
            _record_edit(
                db, page, user_id, changed_at, live_editors=people or {user_id}
            )
        else:
            page.version += 1
            page.updated_at = now
            _touch(doc)
    saved = SavedState(row.state, row.revision, has_other_edits=other)
    db.commit()
    return saved


def newer_state(db: Session, page_id: uuid.UUID, revision: int) -> SavedState | None:
    """The saved shared document, if something other than this session has changed it."""
    current = db.scalar(select(DocPageState.revision).where(DocPageState.page_id == page_id))
    if current is None or current == revision:
        return None
    row = _locked_state(db, page_id)
    return SavedState(row.state, row.revision, has_other_edits=True) if row else None


# History


def _summary(revision: DocPageRevision, names: dict[uuid.UUID, str]) -> DocRevisionSummary:
    others = [
        names[person_id]
        for value in revision.contributor_ids or []
        if (person_id := uuid.UUID(value)) in names and person_id != revision.user_id
    ]
    author = names.get(revision.user_id) if revision.user_id else None
    return DocRevisionSummary(
        id=revision.id,
        version=revision.version,
        kind=revision.kind,
        title=revision.title,
        user_name=author,
        contributor_names=([author] if author else []) + sorted(others, key=str.lower),
        created_at=revision.created_at,
        updated_at=revision.updated_at,
    )


def _people_in(revisions: Iterable[DocPageRevision]) -> set[uuid.UUID | None]:
    people: set[uuid.UUID | None] = set()
    for revision in revisions:
        people |= {revision.user_id, *(uuid.UUID(item) for item in revision.contributor_ids or [])}
    return people


def _read_revision(db: Session, revision: DocPageRevision) -> DocRevisionRead:
    summary = _summary(revision, _names(db, _people_in([revision])))
    return DocRevisionRead(
        **summary.model_dump(), content=with_current_attachment_urls(revision.content)
    )


def list_revisions(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID
) -> list[DocRevisionSummary]:
    """A page's history, newest first. Old versions can hold removed text, so it needs edit access."""
    page = _page_with_history(db, user_id, page_id)
    revisions = db.scalars(
        select(DocPageRevision)
        .options(defer(DocPageRevision.content))
        .where(DocPageRevision.page_id == page.id)
        .order_by(DocPageRevision.updated_at.desc(), DocPageRevision.version.desc())
    ).all()
    names = _names(db, _people_in(revisions))
    return [_summary(revision, names) for revision in revisions]


def _page_with_history(db: Session, user_id: uuid.UUID, page_id: uuid.UUID) -> DocPage:
    """The page, if the user has edit access. This also works when it is archived or protected."""
    page, doc = get_page_for_user(db, user_id, page_id)
    _doc, role = get_doc_for_user(db, user_id, doc.id)
    if role not in ("edit", "manage"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="You need edit access to this document"
        )
    return page


def _get_revision(db: Session, page_id: uuid.UUID, revision_id: uuid.UUID) -> DocPageRevision:
    revision = db.scalar(
        select(DocPageRevision).where(
            DocPageRevision.id == revision_id, DocPageRevision.page_id == page_id
        )
    )
    if revision is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page version not found")
    return revision


def get_revision(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, revision_id: uuid.UUID
) -> DocRevisionRead:
    page = _page_with_history(db, user_id, page_id)
    return _read_revision(db, _get_revision(db, page.id, revision_id))


def restore_revision(
    db: Session,
    user_id: uuid.UUID,
    page_id: uuid.UUID,
    revision_id: uuid.UUID,
    payload: DocRevisionRestore,
) -> DocPageRead:
    """Bring back an earlier version as a new one. The version it replaces stays in the history.

    The shared document is changed rather than replaced, so people editing it live see the change
    and stay connected.
    """
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_version(page, payload.expected_version)
    revision = _get_revision(db, page.id, revision_id)
    page.title = revision.title
    _set_copy(db, page, {user_id}, revision.content)
    _update_state(db, page)
    now = _finish_change(db, page, doc, user_id, {user_id})
    db.add(_new_revision(page, user_id, "restore", now))
    db.commit()
    doc_live.page_changed(page.id)
    db.refresh(page)
    return _read_page(db, user_id, page, doc)


def save_conflict_copy(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocConflictCopy
) -> DocRevisionRead:
    """Keep edits that could not be saved in the page's history, without changing the page."""
    page, _doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    validate_doc_content(payload.content, synced=page.kind == "synced")
    now = datetime.now(UTC)
    revision = DocPageRevision(
        page_id=page.id,
        version=page.version,
        kind="conflict",
        title=payload.title,
        content=payload.content,
        user_id=user_id,
        contributor_ids=[str(user_id)],
        created_at=now,
        updated_at=now,
    )
    db.add(revision)
    db.commit()
    db.refresh(revision)
    return _read_revision(db, revision)
