"""Documents: the list and search, changes to a document, sharing, images and task links."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from fastapi import HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import case, delete, func, null, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import (
    Board,
    BoardColumn,
    BoardMember,
    Doc,
    DocAttachment,
    DocFavorite,
    DocPage,
    DocPageTask,
    DocShare,
    Task,
    User,
)
from app.schemas.doc import (
    DocAttachmentRead,
    DocCreate,
    DocDetail,
    DocDuplicate,
    DocMatch,
    DocPageSummary,
    DocPeople,
    DocPerson,
    DocRead,
    DocShareInput,
    DocSharingUpdate,
    DocUpdate,
    TaskDocPage,
    TaskReference,
)
from app.services.doc_access import (
    accessible_doc_ids,
    doc_access,
    doc_roles,
    get_doc_for_user,
)
from app.services.doc_content import attachment_path, image_attachment_ids, with_copied_images
from app.services.ownership import board_access, get_board_for_user, get_task_for_user, owned_task_query
from app.services.search_service import _clean, _contains, _like_pattern, _snippet
from app.services.storage import (
    IMAGE_CONTENT_TYPES,
    get_storage,
    read_upload_limited,
    safe_original_name,
)

DocFilter = Literal["active", "favorites", "archived"]
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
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
            .where(DocPage.doc_id.in_(doc_ids))
            .group_by(DocPage.doc_id)
        ).all()
    }
    return [
        DocRead(
            id=doc.id,
            title=doc.title,
            board_id=doc.board_id if doc.board_id in boards else None,
            board_name=boards.get(doc.board_id),
            role=roles[doc.id],
            is_favorite=doc.id in favorites,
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
        select(DocPage.id, DocPage.parent_page_id, DocPage.position, DocPage.title, DocPage.version)
        .where(DocPage.doc_id == doc.id)
        .order_by(DocPage.position, DocPage.created_at, DocPage.id)
    ).all()
    return DocDetail(
        **_read_docs(db, user_id, [doc])[0].model_dump(),
        pages=[
            DocPageSummary(id=id_, parent_page_id=parent, position=position, title=title, version=version)
            for id_, parent, position, title, version in pages
        ],
    )


def _matches(db: Session, docs: list[Doc], query: str, pattern: str) -> dict[uuid.UUID, DocMatch]:
    """The best matching page of each document: title matches first, then content matches."""
    rows = db.execute(
        select(
            DocPage.doc_id,
            DocPage.id,
            DocPage.title,
            case(
                (_contains(DocPage.title, pattern), null()),
                else_=_snippet(DocPage.content_text, query),
            ),
        )
        .where(
            DocPage.doc_id.in_([doc.id for doc in docs]),
            or_(_contains(DocPage.title, pattern), _contains(DocPage.content_text, pattern)),
        )
        .distinct(DocPage.doc_id)
        .order_by(
            DocPage.doc_id,
            case((_contains(DocPage.title, pattern), 0), else_=1),
            DocPage.position,
            DocPage.id,
        )
    ).all()
    return {
        doc_id: DocMatch(page_id=page_id, title=title, snippet=_clean(snippet))
        for doc_id, page_id, title, snippet in rows
    }


def list_docs(
    db: Session, user_id: uuid.UUID, show: DocFilter = "active", query: str | None = None
) -> list[DocRead]:
    """Documents the user can open, most recently edited first. Those on archived boards are hidden."""
    stmt = (
        select(Doc)
        .join(Board, Board.id == Doc.board_id)
        .where(doc_access(user_id), Board.archived_at.is_(None))
    )
    if show == "archived":
        stmt = stmt.where(Doc.archived_at.is_not(None))
    else:
        stmt = stmt.where(Doc.archived_at.is_(None))
    if show == "favorites":
        stmt = stmt.where(
            Doc.id.in_(select(DocFavorite.doc_id).where(DocFavorite.user_id == user_id))
        )
    needle = " ".join((query or "").split())
    pattern = _like_pattern(needle)
    if needle:
        in_page = select(DocPage.doc_id).where(
            or_(_contains(DocPage.title, pattern), _contains(DocPage.content_text, pattern))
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


def create_doc(db: Session, user_id: uuid.UUID, payload: DocCreate) -> DocDetail:
    from app.services.doc_page_service import add_page

    board = _get_target_board(db, user_id, payload.board_id)
    doc = Doc(board_id=board.id, title=payload.title, created_by_user_id=user_id)
    db.add(doc)
    db.flush()
    add_page(db, user_id, doc.id, payload.first_page_title, None, position=0)
    db.commit()
    return get_doc(db, user_id, doc.id)


def update_doc(db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, payload: DocUpdate) -> DocDetail:
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True, lock=True)
    doc.title = payload.title
    doc.updated_at = datetime.now(UTC)
    db.commit()
    return get_doc(db, user_id, doc_id)


def set_archived(db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, archived: bool) -> DocDetail:
    doc, _role = get_doc_for_user(db, user_id, doc_id, manage=True, lock=True)
    if archived and doc.archived_at is None:
        doc.archived_at = datetime.now(UTC)
    elif not archived:
        doc.archived_at = None
    db.commit()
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
    """Copy a document's pages and images. Sharing, comments, history and favorites are not copied."""
    from app.services.doc_page_service import copy_pages

    source, _role = get_doc_for_user(db, user_id, doc_id, lock=True)
    board = _get_target_board(db, user_id, payload.board_id)
    copy = Doc(
        board_id=board.id,
        title=copy_title(source.title),
        # Keeps the same access for board members, so a copy never gives them more.
        board_role=source.board_role,
        created_by_user_id=user_id,
    )
    db.add(copy)
    db.flush()
    pages = list(db.scalars(select(DocPage).where(DocPage.doc_id == source.id)).all())
    new_keys: list[str] = []
    storage = get_storage()
    try:
        images = _copy_images(db, source.id, copy.id, pages, new_keys)
        contents = {page.id: with_copied_images(page.content, images) for page in pages}
        copy_pages(db, user_id, copy.id, pages, contents)
        db.commit()
    except BaseException:
        db.rollback()
        for key in new_keys:
            storage.delete(key)
        raise
    return get_doc(db, user_id, copy.id)


def _copy_images(
    db: Session, source_id: uuid.UUID, copy_id: uuid.UUID, pages: list[DocPage], new_keys: list[str]
) -> dict[uuid.UUID, uuid.UUID]:
    """Copy the image files the pages use. Adds their storage keys to `new_keys` as it goes."""
    used: set[uuid.UUID] = set()
    for page in pages:
        used |= image_attachment_ids(page.content)
    storage = get_storage()
    copies: dict[uuid.UUID, uuid.UUID] = {}
    for attachment in db.scalars(
        select(DocAttachment).where(DocAttachment.doc_id == source_id, DocAttachment.id.in_(used))
    ).all():
        key, _kind, size = storage.save(
            original_name=attachment.original_name,
            content_type=attachment.content_type,
            data=storage.open(attachment.storage_key).read_bytes(),
        )
        new_keys.append(key)
        copied = DocAttachment(
            id=uuid.uuid4(),
            doc_id=copy_id,
            original_name=attachment.original_name,
            storage_key=key,
            content_type=attachment.content_type,
            size_bytes=size,
        )
        db.add(copied)
        copies[attachment.id] = copied.id
    return copies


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


# Images


async def upload_image(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, upload: UploadFile
) -> DocAttachmentRead:
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True)
    name = safe_original_name(upload.filename or "image")
    content_type = (upload.content_type or "").split(";")[0].strip().lower()
    if content_type not in IMAGE_CONTENT_TYPES or Path(name).suffix.lower() not in IMAGE_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only images can be added to a document",
        )
    data = await read_upload_limited(upload, get_settings().max_upload_bytes)
    storage = get_storage()
    storage_key, _kind, size = storage.save(
        original_name=name, content_type=content_type, data=data
    )
    attachment = DocAttachment(
        doc_id=doc.id,
        original_name=name,
        storage_key=storage_key,
        content_type=content_type,
        size_bytes=size,
    )
    db.add(attachment)
    try:
        db.commit()
    except BaseException:
        db.rollback()
        storage.delete(storage_key)
        raise
    return DocAttachmentRead(
        id=attachment.id,
        original_name=attachment.original_name,
        download_url=f"{get_settings().public_base}{attachment_path(attachment.id)}",
    )


def download_image(db: Session, user_id: uuid.UUID, attachment_id: uuid.UUID) -> FileResponse:
    attachment = db.scalar(
        select(DocAttachment).where(
            DocAttachment.id == attachment_id,
            DocAttachment.doc_id.in_(accessible_doc_ids(user_id)),
        )
    )
    if attachment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")
    return FileResponse(
        path=get_storage().open(attachment.storage_key),
        media_type=attachment.content_type,
        filename=attachment.original_name,
    )


# Links between tasks and pages


def get_task_references(
    db: Session, user_id: uuid.UUID, task_ids: list[uuid.UUID]
) -> list[TaskReference]:
    """The current title and status of each task. Tasks the user cannot open are left out."""
    rows = db.execute(
        select(
            Task.id, Task.title, Board.id, BoardColumn.name, BoardColumn.color, BoardColumn.is_done
        )
        .join(BoardColumn, BoardColumn.id == Task.column_id)
        .join(Board, Board.id == BoardColumn.board_id)
        .where(board_access(user_id), Task.id.in_(task_ids))
    ).all()
    return [
        TaskReference(
            id=id_,
            title=title,
            board_id=board_id,
            status_name=name,
            status_color=color,
            is_done=is_done,
        )
        for id_, title, board_id, name, color, is_done in rows
    ]


def list_task_pages(db: Session, user_id: uuid.UUID, task_id: uuid.UUID) -> list[TaskDocPage]:
    """Pages that reference a task. The user must be able to open both the task and the document."""
    task = get_task_for_user(db, user_id, task_id)
    rows = db.execute(
        select(DocPage.id, DocPage.title, Doc.id, Doc.title)
        .join(DocPageTask, DocPageTask.page_id == DocPage.id)
        .join(Doc, Doc.id == DocPage.doc_id)
        .join(Board, Board.id == Doc.board_id)
        .where(
            DocPageTask.task_id == task.id,
            doc_access(user_id),
            Doc.archived_at.is_(None),
            Board.archived_at.is_(None),
        )
        .order_by(func.lower(Doc.title), func.lower(DocPage.title), DocPage.id)
    ).all()
    return [
        TaskDocPage(page_id=page_id, page_title=page_title, doc_id=doc_id, doc_title=doc_title)
        for page_id, page_title, doc_id, doc_title in rows
    ]


def sync_task_links(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, task_ids: set[uuid.UUID]
) -> None:
    """Make the page's task links match its content.

    New links are only added to tasks the user can open. Existing ones are kept even if this user
    cannot open the task, so their edits do not break other people's links.
    """
    stale = delete(DocPageTask).where(DocPageTask.page_id == page_id)
    if task_ids:
        stale = stale.where(DocPageTask.task_id.not_in(task_ids))
    db.execute(stale)
    if not task_ids:
        return
    allowed = db.scalars(
        owned_task_query(user_id).with_only_columns(Task.id).where(Task.id.in_(task_ids))
    ).all()
    for task_id in allowed:
        db.execute(
            insert(DocPageTask).values(page_id=page_id, task_id=task_id).on_conflict_do_nothing()
        )
