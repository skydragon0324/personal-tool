"""Documents: the list and search, changes to a document, templates and sharing."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import and_, case, delete, func, null, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from app.models import (
    Board,
    BoardMember,
    Doc,
    DocFavorite,
    DocPage,
    DocShare,
    User,
)
from app.schemas.doc import (
    DocCreate,
    DocDetail,
    DocDuplicate,
    DocFromTemplate,
    DocMatch,
    DocPageSummary,
    DocPeople,
    DocPerson,
    DocRead,
    DocSettings,
    DocShareInput,
    DocSharingUpdate,
    DocTemplateCreate,
    DocUpdate,
)
from app.services.doc_access import (
    accessible_doc_ids,
    doc_access,
    doc_roles,
    get_doc_for_user,
)
from app.services.doc_content import with_copied_attachments
from app.services.doc_file_service import copy_files, cover_attachment_id
from app.services.ownership import board_access, get_board_for_user
from app.services.search_service import _clean, _contains, _like_pattern, _snippet
from app.services.storage import get_storage

DocFilter = Literal["active", "favorites", "wikis", "templates", "archived"]
COPY_SUFFIX = " (copy)"


def copy_title(title: str) -> str:
    return title + COPY_SUFFIX if len(title) + len(COPY_SUFFIX) <= 160 else title


def _read_docs(db: Session, user_id: uuid.UUID, docs: list[Doc]) -> list[DocRead]:
    if not docs:
        return []
    doc_ids = [doc.id for doc in docs]
    roles = doc_roles(db, docs, user_id)
    boards = {
        board_id: name
        for board_id, name in db.execute(
            select(Board.id, Board.name).where(
                Board.id.in_({doc.board_id for doc in docs}), board_access(user_id)
            )
        ).all()
    }
    favorites = set(
        db.scalars(
            select(DocFavorite.doc_id).where(
                DocFavorite.user_id == user_id, DocFavorite.doc_id.in_(doc_ids)
            )
        ).all()
    )
    counts = {
        doc_id: int(count)
        for doc_id, count in db.execute(
            select(DocPage.doc_id, func.count(DocPage.id))
            .where(DocPage.doc_id.in_(doc_ids), DocPage.kind == "page")
            .group_by(DocPage.doc_id)
        ).all()
    }
    owners = {
        owner_id: name
        for owner_id, name in db.execute(
            select(User.id, User.display_name).where(
                User.id.in_({doc.created_by_user_id for doc in docs if doc.created_by_user_id})
            )
        ).all()
    }
    return [
        DocRead(
            id=doc.id,
            title=doc.title,
            owner_name=owners.get(doc.created_by_user_id),
            board_id=doc.board_id if doc.board_id in boards else None,
            board_name=boards.get(doc.board_id),
            role=roles[doc.id],
            is_favorite=doc.id in favorites,
            is_wiki=doc.is_wiki,
            is_protected=doc.protected_at is not None,
            template_kind=doc.template_kind,
            page_count=counts.get(doc.id, 0),
            archived_at=doc.archived_at,
            created_at=doc.created_at,
            updated_at=doc.updated_at,
        )
        for doc in docs
        if doc.id in roles
    ]


def read_doc_detail(db: Session, user_id: uuid.UUID, doc: Doc) -> DocDetail:
    pages = db.execute(
        select(
            DocPage.id,
            DocPage.parent_page_id,
            DocPage.position,
            DocPage.title,
            DocPage.icon,
            DocPage.protected_at,
            DocPage.version,
        )
        .where(DocPage.doc_id == doc.id, DocPage.kind == "page")
        .order_by(DocPage.position, DocPage.created_at, DocPage.id)
    ).all()
    return DocDetail(
        **_read_docs(db, user_id, [doc])[0].model_dump(),
        pages=[
            DocPageSummary(
                id=id_,
                parent_page_id=parent,
                position=position,
                title=title,
                icon=icon,
                is_protected=protected_at is not None,
                version=version,
            )
            for id_, parent, position, title, icon, protected_at, version in pages
        ],
    )


def _matches(db: Session, docs: list[Doc], query: str, pattern: str) -> dict[uuid.UUID, DocMatch]:
    """The best matching page of each document: title matches first, then content matches.

    Text in a synced block matches the page that the block was made on.
    """
    home = aliased(DocPage)
    is_title = and_(DocPage.kind == "page", _contains(DocPage.title, pattern))
    rows = db.execute(
        select(
            DocPage.doc_id,
            func.coalesce(home.id, DocPage.id),
            func.coalesce(home.title, DocPage.title),
            case((is_title, null()), else_=_snippet(DocPage.content_text, query)),
        )
        .outerjoin(home, and_(home.id == DocPage.home_page_id, home.doc_id == DocPage.doc_id))
        .where(
            DocPage.doc_id.in_([doc.id for doc in docs]),
            or_(DocPage.kind == "page", home.id.is_not(None)),
            or_(is_title, _contains(DocPage.content_text, pattern)),
        )
        .distinct(DocPage.doc_id)
        .order_by(
            DocPage.doc_id,
            case((is_title, 0), else_=1),
            DocPage.position,
            DocPage.id,
        )
    ).all()
    return {
        doc_id: DocMatch(page_id=page_id, title=title, snippet=_clean(snippet))
        for doc_id, page_id, title, snippet in rows
    }


def list_docs(
    db: Session,
    user_id: uuid.UUID,
    show: DocFilter = "active",
    query: str | None = None,
    board_id: uuid.UUID | None = None,
) -> list[DocRead]:
    """Documents the user can open, most recently edited first.

    With `board_id`, only those on that board, which the user must be able to open. Access to one of
    its documents is not enough. Without it, documents on archived boards are hidden.
    """
    stmt = select(Doc).join(Board, Board.id == Doc.board_id).where(doc_access(user_id))
    if board_id is None:
        stmt = stmt.where(Board.archived_at.is_(None))
    else:
        board = get_board_for_user(db, user_id, board_id)
        stmt = stmt.where(Doc.board_id == board.id)
    if show == "archived":
        stmt = stmt.where(Doc.archived_at.is_not(None))
    else:
        stmt = stmt.where(Doc.archived_at.is_(None))
    if show == "templates":
        stmt = stmt.where(Doc.template_kind.is_not(None))
    elif show != "archived":
        stmt = stmt.where(Doc.template_kind.is_(None))
    if show == "wikis":
        stmt = stmt.where(Doc.is_wiki.is_(True))
    if show == "favorites":
        stmt = stmt.where(
            Doc.id.in_(select(DocFavorite.doc_id).where(DocFavorite.user_id == user_id))
        )
    needle = " ".join((query or "").split())
    pattern = _like_pattern(needle)
    if needle:
        in_page = select(DocPage.doc_id).where(
            or_(
                and_(DocPage.kind == "page", _contains(DocPage.title, pattern)),
                _contains(DocPage.content_text, pattern),
            )
        )
        stmt = stmt.where(or_(_contains(Doc.title, pattern), Doc.id.in_(in_page)))
    docs = list(db.scalars(stmt.order_by(Doc.updated_at.desc(), Doc.id)).all())
    result = _read_docs(db, user_id, docs)
    if needle and docs:
        matches = _matches(db, docs, needle, pattern)
        for item in result:
            item.match = matches.get(item.id)
    return result


def get_doc(db: Session, user_id: uuid.UUID, doc_id: uuid.UUID) -> DocDetail:
    doc, _role = get_doc_for_user(db, user_id, doc_id)
    return read_doc_detail(db, user_id, doc)


def _get_target_board(db: Session, user_id: uuid.UUID, board_id: uuid.UUID) -> Board:
    board = get_board_for_user(db, user_id, board_id)
    if board.archived_at is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Choose a board that is not archived",
        )
    return board


def _create_once(
    db: Session,
    user_id: uuid.UUID,
    payload: DocCreate | DocFromTemplate,
    create: Callable[[uuid.UUID], DocDetail],
) -> DocDetail:
    """Create a document, or return the one that an earlier request with the same id created.

    `create` gets the new document's id. It is made from the user's id and the request's, so nobody
    can use it to find someone else's document.
    """
    if payload.request_id is None:
        return create(uuid.uuid4())
    doc_id = uuid.uuid5(user_id, str(payload.request_id))

    def find_earlier() -> DocDetail | None:
        doc = db.get(Doc, doc_id)
        if doc is None:
            return None
        earlier = get_doc(db, user_id, doc.id)
        if doc.board_id != payload.board_id or doc.title != payload.title:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This document was already created with other details. Close this form to find it in the list.",
            )
        return earlier

    earlier = find_earlier()
    if earlier is not None:
        return earlier
    try:
        return create(doc_id)
    except IntegrityError:
        # The same request arrived twice at once, and the other one finished first.
        db.rollback()
        earlier = find_earlier()
        if earlier is None:
            raise
        return earlier


def create_doc(db: Session, user_id: uuid.UUID, payload: DocCreate) -> DocDetail:
    from app.services.doc_page_service import add_page

    def create(doc_id: uuid.UUID) -> DocDetail:
        board = _get_target_board(db, user_id, payload.board_id)
        doc = Doc(
            id=doc_id, board_id=board.id, title=payload.title, created_by_user_id=user_id
        )
        db.add(doc)
        db.flush()
        add_page(db, user_id, doc.id, payload.first_page_title, None, position=0)
        db.commit()
        return get_doc(db, user_id, doc.id)

    return _create_once(db, user_id, payload, create)


def update_doc(db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocUpdate) -> DocDetail:
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True, lock=True)
    doc.title = payload.title
    doc.updated_at = datetime.now(UTC)
    db.commit()
    return get_doc(db, user_id, doc_id)


def set_archived(db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, archived: bool) -> DocDetail:
    from app.services import doc_live

    doc, _role = get_doc_for_user(db, user_id, doc_id, manage=True, lock=True)
    if archived and doc.archived_at is None:
        doc.archived_at = datetime.now(UTC)
    elif not archived:
        doc.archived_at = None
    db.commit()
    for page in _pages(db, doc.id):
        doc_live.page_changed(page.id)
    return get_doc(db, user_id, doc_id)


def set_favorite(db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, favorite: bool) -> None:
    doc, _role = get_doc_for_user(db, user_id, doc_id)
    if favorite:
        db.execute(
            insert(DocFavorite).values(user_id=user_id, doc_id=doc.id).on_conflict_do_nothing()
        )
    else:
        db.execute(
            delete(DocFavorite).where(DocFavorite.user_id == user_id, DocFavorite.doc_id == doc.id)
        )
    db.commit()


def duplicate_doc(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocDuplicate
) -> DocDetail:
    """Copy a document's pages and files. Sharing, comments, history and favorites are not copied.

    Synced blocks in the copy stay linked to the same source. Protection is not copied.
    """
    source, _role = get_doc_for_user(db, user_id, doc_id, lock=True)
    return _copy_doc(
        db,
        user_id,
        source,
        payload.board_id,
        copy_title(source.title),
        template_kind=source.template_kind,
    )


def _pages(db: Session, doc_id: uuid.UUID) -> list[DocPage]:
    return list(
        db.scalars(
            select(DocPage).where(DocPage.doc_id == doc_id, DocPage.kind == "page")
        ).all()
    )


def _copy_doc(
    db: Session,
    user_id: uuid.UUID,
    source: Doc,
    board_id: uuid.UUID,
    title: str,
    *,
    template_kind: str | None,
    page_ids: set[uuid.UUID] | None = None,
    copy_id: uuid.UUID | None = None,
) -> DocDetail:
    """Make a new document from all of another's pages, or only `page_ids`."""
    board = _get_target_board(db, user_id, board_id)
    copy = Doc(
        id=copy_id or uuid.uuid4(),
        board_id=board.id,
        title=title,
        # Keeps the same access for board members, so a copy never gives them more.
        board_role=source.board_role,
        created_by_user_id=user_id,
        is_wiki=source.is_wiki and template_kind != "page",
        template_kind=template_kind,
    )
    db.add(copy)
    db.flush()
    copy_into_doc(db, user_id, source, copy.id, page_ids, commit=True)
    return get_doc(db, user_id, copy.id)


def copy_into_doc(
    db: Session,
    user_id: uuid.UUID,
    source: Doc,
    target_id: uuid.UUID,
    page_ids: set[uuid.UUID] | None = None,
    *,
    commit: bool = False,
) -> list[DocPage]:
    """Copy pages, with the files they use, into another document. The caller checks access.

    Copied files are deleted again if this fails. Without `commit`, the caller must commit.
    """
    from app.services.doc_page_service import copy_pages

    pages = [page for page in _pages(db, source.id) if page_ids is None or page.id in page_ids]
    new_keys: list[str] = []
    try:
        files = copy_files(db, source.id, target_id, pages, new_keys)
        contents = {page.id: with_copied_attachments(page.content, files) for page in pages}
        copies = copy_pages(db, user_id, target_id, pages, contents)
        for page in copies.values():
            cover_id = cover_attachment_id(page.cover)
            if cover_id is not None:
                new_id = files.get(cover_id)
                page.cover = f"attachment:{new_id}" if new_id else None
        db.flush()
        if commit:
            db.commit()
    except BaseException:
        db.rollback()
        for key in new_keys:
            get_storage().delete(key)
        raise
    return list(copies.values())


# Wikis, protection and templates


def update_settings(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocSettings
) -> DocDetail:
    from app.services import doc_live

    doc, _role = get_doc_for_user(db, user_id, doc_id, manage=True, lock=True)
    if payload.is_wiki is not None:
        doc.is_wiki = payload.is_wiki
    if payload.is_protected is not None:
        doc.protected_at = (
            (doc.protected_at or datetime.now(UTC)) if payload.is_protected else None
        )
    db.commit()
    for page in _pages(db, doc.id):
        doc_live.page_changed(page.id)
    return get_doc(db, user_id, doc_id)


def create_template(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocTemplateCreate
) -> DocDetail:
    """Save a copy of a document, or of one page and its subpages, as a template."""
    source, _role = get_doc_for_user(db, user_id, doc_id, lock=True)
    page_ids: set[uuid.UUID] | None = None
    if payload.page_id is not None:
        pages = _pages(db, source.id)
        if not any(page.id == payload.page_id for page in pages):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found")
        page_ids = {payload.page_id}
        found = -1
        while found != len(page_ids):
            found = len(page_ids)
            page_ids |= {page.id for page in pages if page.parent_page_id in page_ids}
    return _copy_doc(
        db,
        user_id,
        source,
        payload.board_id,
        payload.title,
        template_kind="page" if page_ids else "doc",
        page_ids=page_ids,
    )


def get_template(db: Session, user_id: uuid.UUID, template_id: uuid.UUID) -> Doc:
    doc = db.scalar(
        select(Doc).where(
            Doc.id == template_id,
            Doc.template_kind.is_not(None),
            Doc.archived_at.is_(None),
            Doc.id.in_(accessible_doc_ids(user_id)),
        )
    )
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Template not found")
    return doc


def create_from_template(
    db: Session, user_id: uuid.UUID, template_id: uuid.UUID, payload: DocFromTemplate
) -> DocDetail:
    def create(doc_id: uuid.UUID) -> DocDetail:
        template = get_template(db, user_id, template_id)
        return _copy_doc(
            db,
            user_id,
            template,
            payload.board_id,
            payload.title,
            template_kind=None,
            copy_id=doc_id,
        )

    return _create_once(db, user_id, payload, create)


# Sharing


def read_people(db: Session, doc: Doc) -> DocPeople:
    board = db.get(Board, doc.board_id)
    assert board is not None
    members = set(
        db.scalars(select(BoardMember.user_id).where(BoardMember.board_id == board.id)).all()
    )
    shares = {
        user_id: role
        for user_id, role in db.execute(
            select(DocShare.user_id, DocShare.role).where(DocShare.doc_id == doc.id)
        ).all()
    }
    on_board = members | {board.user_id}
    users = db.scalars(
        select(User)
        .where(User.id.in_(on_board | set(shares)))
        .order_by(func.lower(User.display_name), User.id)
    ).all()
    people = []
    for user in users:
        manages = user.id == board.user_id or (
            user.id in members and user.id == doc.created_by_user_id
        )
        people.append(
            DocPerson(
                user_id=user.id,
                display_name=user.display_name,
                login_id=user.login_id,
                role="manage" if manages else shares.get(user.id, doc.board_role),
                on_board=user.id in on_board,
                has_share=user.id in shares and not manages,
            )
        )
    people.sort(key=lambda person: person.role != "manage")
    return DocPeople(board_role=doc.board_role, people=people)


def list_people(db: Session, user_id: uuid.UUID, doc_id: uuid.UUID) -> DocPeople:
    doc, _role = get_doc_for_user(db, user_id, doc_id)
    return read_people(db, doc)


def update_sharing(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocSharingUpdate
) -> DocPeople:
    doc, _role = get_doc_for_user(db, user_id, doc_id, manage=True, lock=True)
    doc.board_role = payload.board_role
    db.commit()
    return read_people(db, doc)


def share_doc(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocShareInput
) -> DocPeople:
    from app.services.notification_service import notify_doc_shared

    doc, _role = get_doc_for_user(db, user_id, doc_id, manage=True, lock=True)
    person = db.scalar(
        select(User).where(
            func.lower(User.login_id) == payload.login_id, User.is_bootstrap.is_(False)
        )
    )
    if person is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="No account with that login ID"
        )
    current = doc_roles(db, [doc], person.id).get(doc.id)
    if current == "manage":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="This person already manages the document"
        )
    db.execute(
        insert(DocShare)
        .values(doc_id=doc.id, user_id=person.id, role=payload.role)
        .on_conflict_do_update(index_elements=["doc_id", "user_id"], set_={"role": payload.role})
    )
    if current is None:
        sharer = db.get(User, user_id)
        notify_doc_shared(db, person.id, doc, sharer.display_name if sharer else "Someone")
    db.commit()
    return read_people(db, doc)


def remove_share(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, person_id: uuid.UUID
) -> DocPeople:
    """Remove someone's own access. Board members go back to the access the board has."""
    doc, _role = get_doc_for_user(db, user_id, doc_id, manage=True, lock=True)
    db.execute(delete(DocShare).where(DocShare.doc_id == doc.id, DocShare.user_id == person_id))
    db.commit()
    return read_people(db, doc)
