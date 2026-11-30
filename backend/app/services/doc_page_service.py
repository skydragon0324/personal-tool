"""Pages of a document: the page tree, saving content, and version history."""

from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, defer

from app.models import Doc, DocPage, DocPageRevision, User
from app.schemas.doc import (
    DocConflictCopy,
    DocDetail,
    DocPageCreate,
    DocPageMove,
    DocPageRead,
    DocPageUpdate,
    DocRevisionRead,
    DocRevisionRestore,
    DocRevisionSummary,
)
from app.services.doc_access import get_doc_for_user, get_page_for_user
from app.services.doc_content import doc_text, referenced_task_ids, validate_doc_content
from app.services.doc_service import copy_title, read_doc_detail, sync_task_links
from app.services.task_serializers import with_current_attachment_urls

# Autosaves by one person within this time share a history entry, so the history stays readable.
REVISION_WINDOW = timedelta(minutes=5)

Pages = dict[uuid.UUID | None, list[DocPage]]


def _touch(doc: Doc) -> None:
    doc.updated_at = datetime.now(UTC)


def _user_name(db: Session, user_id: uuid.UUID | None) -> str | None:
    return db.scalar(select(User.display_name).where(User.id == user_id)) if user_id else None


def _read_page(db: Session, page: DocPage) -> DocPageRead:
    return DocPageRead(
        id=page.id,
        doc_id=page.doc_id,
        parent_page_id=page.parent_page_id,
        position=page.position,
        title=page.title,
        version=page.version,
        content=with_current_attachment_urls(page.content),
        updated_by_name=_user_name(db, page.updated_by_user_id),
        created_at=page.created_at,
        updated_at=page.updated_at,
    )


def _page_not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found")


# The page tree


def _load_tree(db: Session, doc_id: uuid.UUID) -> Pages:
    """A document's pages (without their content) in order, grouped by parent."""
    pages = db.scalars(
        select(DocPage)
        .where(DocPage.doc_id == doc_id)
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


def _new_revision(
    page: DocPage,
    user_id: uuid.UUID,
    kind: Literal["created", "edit", "restore"],
    now: datetime,
) -> DocPageRevision:
    return DocPageRevision(
        page_id=page.id,
        version=page.version,
        kind=kind,
        title=page.title,
        content=page.content,
        user_id=user_id,
        created_at=now,
        updated_at=now,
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
) -> DocPage:
    """Add a page and the first entry in its history. Caller commits."""
    page = DocPage(
        id=uuid.uuid4(),
        doc_id=doc_id,
        parent_page_id=parent_page_id,
        position=position,
        title=title,
        content=content,
        content_text=doc_text(content),
        version=1,
        updated_by_user_id=user_id,
    )
    db.add(page)
    db.flush()
    db.add(_new_revision(page, user_id, "created", datetime.now(UTC)))
    sync_task_links(db, user_id, page.id, referenced_task_ids(content))
    return page


def copy_pages(
    db: Session,
    user_id: uuid.UUID,
    doc_id: uuid.UUID,
    pages: list[DocPage],
    contents: dict[uuid.UUID, dict[str, Any] | None],
) -> dict[uuid.UUID, DocPage]:
    """Copy pages into a document, keeping their tree. Returns the copies by original id.

    A page whose parent is not being copied keeps the same parent.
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
        )
        for page in pages
    }
    for page in pages:
        parent = copies.get(page.parent_page_id) if page.parent_page_id else None
        copies[page.id].parent_page_id = parent.id if parent else page.parent_page_id
    db.flush()
    return copies


def create_page(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocPageCreate
) -> DocPageRead:
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True, lock=True)
    tree = _load_tree(db, doc.id)
    if payload.parent_page_id is not None:
        if not any(page.id == payload.parent_page_id for pages in tree.values() for page in pages):
            raise _page_not_found()
    siblings = tree.get(payload.parent_page_id, [])
    _renumber(siblings)
    page = add_page(
        db, user_id, doc.id, payload.title, payload.parent_page_id, position=len(siblings)
    )
    _touch(doc)
    db.commit()
    db.refresh(page)
    return _read_page(db, page)


def get_page(db: Session, user_id: uuid.UUID, page_id: uuid.UUID) -> DocPageRead:
    page, _doc = get_page_for_user(db, user_id, page_id)
    return _read_page(db, page)


def move_page(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocPageMove
) -> DocDetail:
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    tree = _load_tree(db, doc.id)
    target = payload.parent_page_id
    if target is not None:
        if target in _subtree_ids(tree, page.id):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="A page cannot be moved inside itself or its subpages",
            )
        if not any(item.id == target for pages in tree.values() for item in pages):
            raise _page_not_found()
    _renumber(item for item in tree.get(page.parent_page_id, []) if item.id != page.id)
    siblings = [item for item in tree.get(target, []) if item.id != page.id]
    siblings.insert(min(payload.position, len(siblings)), page)
    page.parent_page_id = target
    _renumber(siblings)
    _touch(doc)
    db.commit()
    return read_doc_detail(db, user_id, doc)


def duplicate_page(db: Session, user_id: uuid.UUID, page_id: uuid.UUID) -> DocPageRead:
    """Copy a page and its subpages, right after the original. Comments and history are not copied."""
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    tree = _load_tree(db, doc.id)
    ids = _subtree_ids(tree, page.id)
    originals = list(
        db.scalars(
            select(DocPage).where(DocPage.id.in_(ids)).execution_options(populate_existing=True)
        ).all()
    )
    copies = copy_pages(
        db, user_id, doc.id, originals, {item.id: item.content for item in originals}
    )
    copy = copies[page.id]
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
    return _read_page(db, copy)


def delete_page(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, children: Literal["move", "delete"]
) -> DocDetail:
    """Permanently delete a page with its comments and history.

    Its subpages either take its place ("move") or are deleted too ("delete").
    """
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    tree = _load_tree(db, doc.id)
    total = sum(len(pages) for pages in tree.values())
    removed = _subtree_ids(tree, page.id) if children == "delete" else {page.id}
    if len(removed) >= total:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A document must keep at least one page",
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
    return read_doc_detail(db, user_id, doc)


# Saving and history


def _latest_revision(db: Session, page_id: uuid.UUID) -> DocPageRevision | None:
    return db.scalar(
        select(DocPageRevision)
        .where(DocPageRevision.page_id == page_id, DocPageRevision.kind != "conflict")
        .order_by(DocPageRevision.version.desc(), DocPageRevision.created_at.desc())
        .limit(1)
    )


def _record_edit(db: Session, page: DocPage, user_id: uuid.UUID, now: datetime, separate: bool) -> None:
    latest = _latest_revision(db, page.id)
    if (
        not separate
        and latest is not None
        and latest.kind == "edit"
        and latest.user_id == user_id
        and now - latest.created_at < REVISION_WINDOW
    ):
        latest.version = page.version
        latest.title = page.title
        latest.content = page.content
        latest.updated_at = now
    else:
        db.add(_new_revision(page, user_id, "edit", now))


def _require_version(page: DocPage, expected: int) -> None:
    if page.version != expected:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This page was changed somewhere else",
        )


def _set_content(
    db: Session, page: DocPage, user_id: uuid.UUID, content: dict[str, Any] | None
) -> None:
    page.content = content
    page.content_text = doc_text(content)
    sync_task_links(db, user_id, page.id, referenced_task_ids(content))


def update_page(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocPageUpdate
) -> DocPageRead:
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_version(page, payload.expected_version)
    changed = payload.model_fields_set & {"title", "content"}
    if not changed:
        return _read_page(db, page)
    if "content" in changed:
        validate_doc_content(payload.content)
        _set_content(db, page, user_id, payload.content)
    if "title" in changed and payload.title is not None:
        page.title = payload.title
    now = datetime.now(UTC)
    page.version += 1
    page.updated_by_user_id = user_id
    page.updated_at = now
    _record_edit(db, page, user_id, now, payload.new_revision)
    _touch(doc)
    db.commit()
    db.refresh(page)
    return _read_page(db, page)


def _read_revision(db: Session, revision: DocPageRevision) -> DocRevisionRead:
    return DocRevisionRead(
        id=revision.id,
        version=revision.version,
        kind=revision.kind,
        title=revision.title,
        user_name=_user_name(db, revision.user_id),
        created_at=revision.created_at,
        updated_at=revision.updated_at,
        content=with_current_attachment_urls(revision.content),
    )


def list_revisions(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID
) -> list[DocRevisionSummary]:
    """A page's history, newest first. Old versions can hold removed text, so it needs edit access."""
    page = _page_with_history(db, user_id, page_id)
    rows = db.execute(
        select(
            DocPageRevision.id,
            DocPageRevision.version,
            DocPageRevision.kind,
            DocPageRevision.title,
            User.display_name,
            DocPageRevision.created_at,
            DocPageRevision.updated_at,
        )
        .outerjoin(User, User.id == DocPageRevision.user_id)
        .where(DocPageRevision.page_id == page.id)
        .order_by(DocPageRevision.updated_at.desc(), DocPageRevision.version.desc())
    ).all()
    return [
        DocRevisionSummary(
            id=id_,
            version=version,
            kind=kind,
            title=title,
            user_name=name,
            created_at=created_at,
            updated_at=updated_at,
        )
        for id_, version, kind, title, name, created_at, updated_at in rows
    ]


def _page_with_history(db: Session, user_id: uuid.UUID, page_id: uuid.UUID) -> DocPage:
    """The page, if the user has edit access. Unlike editing, this also works when it is archived."""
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
    """Bring back an earlier version as a new one. The version it replaces stays in the history."""
    page, doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    _require_version(page, payload.expected_version)
    revision = _get_revision(db, page.id, revision_id)
    now = datetime.now(UTC)
    page.title = revision.title
    _set_content(db, page, user_id, revision.content)
    page.version += 1
    page.updated_by_user_id = user_id
    page.updated_at = now
    db.add(_new_revision(page, user_id, "restore", now))
    _touch(doc)
    db.commit()
    db.refresh(page)
    return _read_page(db, page)


def save_conflict_copy(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocConflictCopy
) -> DocRevisionRead:
    """Keep edits that could not be saved in the page's history, without changing the page."""
    page, _doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    validate_doc_content(payload.content)
    now = datetime.now(UTC)
    revision = DocPageRevision(
        page_id=page.id,
        version=page.version,
        kind="conflict",
        title=payload.title,
        content=payload.content,
        user_id=user_id,
        created_at=now,
        updated_at=now,
    )
    db.add(revision)
    db.commit()
    db.refresh(revision)
    return _read_revision(db, revision)
