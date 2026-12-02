"""Comments on document pages: threads, passages, replies, mentions, assignees and resolving."""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Doc, DocComment, DocCommentMention, DocPage, User
from app.schemas.doc import (
    DocCommentCreate,
    DocCommentPerson,
    DocCommentRead,
    DocCommentUpdate,
)
from app.services.doc_access import accessible_doc_ids, get_page_for_user
from app.services.doc_service import read_people


def _read_comments(db: Session, comments: list[DocComment]) -> list[DocCommentRead]:
    if not comments:
        return []
    mentions: dict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    for comment_id, user_id in db.execute(
        select(DocCommentMention.comment_id, DocCommentMention.user_id).where(
            DocCommentMention.comment_id.in_([comment.id for comment in comments])
        )
    ).all():
        mentions[comment_id].append(user_id)
    user_ids = {user_id for ids in mentions.values() for user_id in ids}
    for comment in comments:
        user_ids |= {
            user_id
            for user_id in (
                comment.author_user_id,
                comment.resolved_by_user_id,
                comment.assignee_user_id,
            )
            if user_id is not None
        }
    names = {
        user_id: name
        for user_id, name in db.execute(
            select(User.id, User.display_name).where(User.id.in_(user_ids))
        ).all()
    }

    def person(user_id: uuid.UUID | None) -> DocCommentPerson | None:
        if user_id is None or user_id not in names:
            return None
        return DocCommentPerson(id=user_id, display_name=names[user_id])

    return [
        DocCommentRead(
            id=comment.id,
            page_id=comment.page_id,
            parent_comment_id=comment.parent_comment_id,
            author=person(comment.author_user_id),
            body=comment.body,
            anchor_start=comment.anchor_start,
            anchor_end=comment.anchor_end,
            anchor_text=comment.anchor_text,
            assignee=person(comment.assignee_user_id),
            mentions=[found for user_id in mentions[comment.id] if (found := person(user_id))],
            resolved_at=comment.resolved_at,
            resolved_by_name=(
                names.get(comment.resolved_by_user_id) if comment.resolved_by_user_id else None
            ),
            created_at=comment.created_at,
        )
        for comment in comments
    ]


def list_comments(db: Session, user_id: uuid.UUID, page_id: uuid.UUID) -> list[DocCommentRead]:
    page, _doc = get_page_for_user(db, user_id, page_id)
    comments = db.scalars(
        select(DocComment)
        .where(DocComment.page_id == page.id)
        .order_by(DocComment.created_at, DocComment.id)
    ).all()
    return _read_comments(db, list(comments))


def _comment_not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Comment not found")


def _require_can_comment(db: Session, doc: Doc, user_id: uuid.UUID) -> None:
    """Someone who can only view could not answer or resolve a comment."""
    if not any(
        person.user_id == user_id and person.role != "view" for person in read_people(db, doc).people
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Comments can only be assigned to people who can comment on this document",
        )


def create_comment(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, payload: DocCommentCreate
) -> DocCommentRead:
    from app.services.notification_service import notify_doc_assigned, notify_doc_mention

    page, doc = get_page_for_user(db, user_id, page_id, comment=True, lock=True)
    parent_id = None
    if payload.parent_comment_id is not None:
        parent = db.scalar(
            select(DocComment).where(
                DocComment.id == payload.parent_comment_id, DocComment.page_id == page.id
            )
        )
        if parent is None:
            raise _comment_not_found()
        # A reply to a reply joins the same thread.
        parent_id = parent.parent_comment_id or parent.id
        if payload.assignee_user_id is not None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Only the first comment of a thread can be assigned",
            )
    if payload.assignee_user_id is not None:
        _require_can_comment(db, doc, payload.assignee_user_id)

    mentioned = set(payload.mention_user_ids)
    if not mentioned <= {person.user_id for person in read_people(db, doc).people}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="You can only mention people who can open this document",
        )
    comment = DocComment(
        id=uuid.uuid4(),
        page_id=page.id,
        parent_comment_id=parent_id,
        author_user_id=user_id,
        body=payload.body,
        # A reply is about the same passage as its thread.
        anchor_start=payload.anchor.start if payload.anchor and not parent_id else None,
        anchor_end=payload.anchor.end if payload.anchor and not parent_id else None,
        anchor_text=payload.anchor.text if payload.anchor and not parent_id else None,
        assignee_user_id=payload.assignee_user_id,
        created_at=datetime.now(UTC),
    )
    db.add(comment)
    db.flush()
    db.add_all(DocCommentMention(comment_id=comment.id, user_id=person) for person in mentioned)
    author = db.get(User, user_id)
    author_name = author.display_name if author else "Someone"
    assignee = payload.assignee_user_id
    if assignee is not None and assignee != user_id:
        notify_doc_assigned(db, assignee, doc, page, author_name)
    # One notice is enough for someone who is also assigned.
    for person in mentioned - {user_id, assignee}:
        notify_doc_mention(db, person, doc, page, author_name)
    db.commit()
    return _read_comments(db, [comment])[0]


def update_comment(
    db: Session, user_id: uuid.UUID, comment_id: uuid.UUID, payload: DocCommentUpdate
) -> DocCommentRead:
    """Resolve, reopen or assign a thread. Anyone who can comment can do this."""
    from app.services.notification_service import notify_doc_assigned

    page_id = db.scalar(
        select(DocComment.page_id)
        .join(DocPage, DocPage.id == DocComment.page_id)
        .where(DocComment.id == comment_id, DocPage.doc_id.in_(accessible_doc_ids(user_id)))
    )
    if page_id is None:
        raise _comment_not_found()
    page, doc = get_page_for_user(db, user_id, page_id, comment=True, lock=True)
    comment = db.scalar(
        select(DocComment)
        .where(DocComment.id == comment_id)
        .execution_options(populate_existing=True)
    )
    if comment is None:
        raise _comment_not_found()
    if comment.parent_comment_id is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Only the first comment of a thread can be resolved",
        )
    if "assignee_user_id" in payload.model_fields_set:
        assignee = payload.assignee_user_id
        if assignee is not None and assignee != comment.assignee_user_id:
            _require_can_comment(db, doc, assignee)
            if assignee != user_id:
                assigner = db.get(User, user_id)
                name = assigner.display_name if assigner else "Someone"
                notify_doc_assigned(db, assignee, doc, page, name)
        comment.assignee_user_id = assignee
    if payload.resolved and comment.resolved_at is None:
        comment.resolved_at = datetime.now(UTC)
        comment.resolved_by_user_id = user_id
    elif payload.resolved is False:
        comment.resolved_at = None
        comment.resolved_by_user_id = None
    db.commit()
    return _read_comments(db, [comment])[0]
