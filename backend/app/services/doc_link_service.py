"""How pages relate to tasks and to each other. Titles and statuses are always the current ones."""

from __future__ import annotations

import uuid

from fastapi import HTTPException, status
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import Board, BoardColumn, Doc, DocPage, DocPageTask, Task
from app.schemas.doc import DocPageTaskRead, PageReference, TaskDocPage, TaskReference
from app.services.doc_access import doc_access, get_page_for_user
from app.services.ownership import board_access, get_task_for_user, owned_task_query
from app.services.search_service import _contains, _like_pattern, _rank

PAGE_SEARCH_LIMIT = 20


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


def get_page_references(
    db: Session, user_id: uuid.UUID, page_ids: list[uuid.UUID]
) -> list[PageReference]:
    """The current title and document of each page. Pages the user cannot open are left out."""
    rows = db.execute(
        select(DocPage.id, DocPage.title, DocPage.icon, Doc.id, Doc.title)
        .join(Doc, Doc.id == DocPage.doc_id)
        .join(Board, Board.id == Doc.board_id)
        .where(doc_access(user_id), DocPage.kind == "page", DocPage.id.in_(page_ids))
    ).all()
    return [
        PageReference(id=id_, title=title, icon=icon, doc_id=doc_id, doc_title=doc_title)
        for id_, title, icon, doc_id, doc_title in rows
    ]


def search_pages(db: Session, user_id: uuid.UUID, query: str) -> list[PageReference]:
    """Pages to link to, by title, in active documents the user can open."""
    needle = " ".join(query.split())
    pattern = _like_pattern(needle)
    stmt = (
        select(DocPage.id, DocPage.title, DocPage.icon, Doc.id, Doc.title)
        .join(Doc, Doc.id == DocPage.doc_id)
        .join(Board, Board.id == Doc.board_id)
        .where(
            doc_access(user_id),
            DocPage.kind == "page",
            Doc.archived_at.is_(None),
            Doc.template_kind.is_(None),
            Board.archived_at.is_(None),
        )
    )
    if needle:
        stmt = stmt.where(or_(_contains(DocPage.title, pattern), _contains(Doc.title, pattern)))
        stmt = stmt.order_by(_rank(DocPage.title, needle))
    rows = db.execute(
        stmt.order_by(DocPage.updated_at.desc(), DocPage.id).limit(PAGE_SEARCH_LIMIT)
    ).all()
    return [
        PageReference(id=id_, title=title, icon=icon, doc_id=doc_id, doc_title=doc_title)
        for id_, title, icon, doc_id, doc_title in rows
    ]


def list_task_pages(db: Session, user_id: uuid.UUID, task_id: uuid.UUID) -> list[TaskDocPage]:
    """Pages related to a task. The user must be able to open both the task and the document."""
    task = get_task_for_user(db, user_id, task_id)
    # A reference inside a synced block counts for the page the block was made on.
    shown = select(func.coalesce(DocPage.home_page_id, DocPage.id), DocPageTask.linked).join(
        DocPageTask, DocPageTask.page_id == DocPage.id
    )
    found: dict[uuid.UUID, bool] = {}
    for page_id, linked in db.execute(shown.where(DocPageTask.task_id == task.id)).all():
        found[page_id] = found.get(page_id, False) or linked
    rows = db.execute(
        select(DocPage.id, DocPage.title, Doc.id, Doc.title)
        .join(Doc, Doc.id == DocPage.doc_id)
        .join(Board, Board.id == Doc.board_id)
        .where(
            DocPage.id.in_(found),
            DocPage.kind == "page",
            doc_access(user_id),
            Doc.archived_at.is_(None),
            Doc.template_kind.is_(None),
            Board.archived_at.is_(None),
        )
        .order_by(func.lower(Doc.title), func.lower(DocPage.title), DocPage.id)
    ).all()
    return [
        TaskDocPage(
            page_id=page_id,
            page_title=page_title,
            doc_id=doc_id,
            doc_title=doc_title,
            linked=found[page_id],
        )
        for page_id, page_title, doc_id, doc_title in rows
    ]


def list_page_tasks(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID
) -> list[DocPageTaskRead]:
    """Tasks related to a page. Tasks the user cannot open are left out."""
    page, _doc = get_page_for_user(db, user_id, page_id)
    related = {
        task_id: (mentioned, linked)
        for task_id, mentioned, linked in db.execute(
            select(DocPageTask.task_id, DocPageTask.mentioned, DocPageTask.linked).where(
                DocPageTask.page_id == page.id
            )
        ).all()
    }
    references = get_task_references(db, user_id, list(related))
    references.sort(key=lambda task: (task.title.lower(), str(task.id)))
    return [
        DocPageTaskRead(
            **task.model_dump(), mentioned=related[task.id][0], linked=related[task.id][1]
        )
        for task in references
    ]


def link_task(db: Session, user_id: uuid.UUID, page_id: uuid.UUID, task_id: uuid.UUID) -> None:
    page, _doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    if page.kind != "page":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="This can only be done with a page",
        )
    task = get_task_for_user(db, user_id, task_id)
    db.execute(
        insert(DocPageTask)
        .values(page_id=page.id, task_id=task.id, mentioned=False, linked=True)
        .on_conflict_do_update(index_elements=["page_id", "task_id"], set_={"linked": True})
    )
    db.commit()


def unlink_task(db: Session, user_id: uuid.UUID, page_id: uuid.UUID, task_id: uuid.UUID) -> None:
    """Remove a link made by hand. A reference in the content stays until it is deleted there."""
    page, _doc = get_page_for_user(db, user_id, page_id, edit=True, lock=True)
    task = get_task_for_user(db, user_id, task_id)
    row = (DocPageTask.page_id == page.id, DocPageTask.task_id == task.id)
    db.execute(delete(DocPageTask).where(*row, DocPageTask.mentioned.is_(False)))
    db.execute(update(DocPageTask).where(*row).values(linked=False))
    db.commit()


def sync_task_links(
    db: Session, user_ids: set[uuid.UUID], page_id: uuid.UUID, task_ids: set[uuid.UUID]
) -> None:
    """Make `mentioned` match the page's content. Links made by hand are not changed.

    New relationships are only added to tasks that one of these editors can open. Existing ones are
    kept even if they cannot, so their edits do not break other people's links.
    """
    gone = [DocPageTask.page_id == page_id]
    if task_ids:
        gone.append(DocPageTask.task_id.not_in(task_ids))
    db.execute(delete(DocPageTask).where(*gone, DocPageTask.linked.is_(False)))
    db.execute(update(DocPageTask).where(*gone).values(mentioned=False))
    if not task_ids:
        return
    for user_id in user_ids:
        allowed = db.scalars(
            owned_task_query(user_id).with_only_columns(Task.id).where(Task.id.in_(task_ids))
        ).all()
        for task_id in allowed:
            db.execute(
                insert(DocPageTask)
                .values(page_id=page_id, task_id=task_id, mentioned=True, linked=False)
                .on_conflict_do_update(
                    index_elements=["page_id", "task_id"], set_={"mentioned": True}
                )
            )
