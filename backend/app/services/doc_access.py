"""Who can do what with a document. Every document endpoint checks access here.

- The board owner, and the document's creator while they are on the board, can **manage** it:
  edit, share, archive and restore.
- Other board members get the document's `board_role` (view, comment or edit).
- A `DocShare` gives one person their own role. It replaces `board_role` for board members, and
  opens this document (not the board) to people outside the board.

Pages, comments, versions and images have no access rules of their own. People without access get
"not found", so they cannot tell whether something exists. Archived documents are read-only.
Protected documents and pages cannot be edited by anyone, but can still be commented on.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models import Board, BoardMember, Doc, DocPage, DocShare
from app.services.ownership import board_access

DocRole = Literal["view", "comment", "edit", "manage"]
_RANK: dict[str, int] = {"view": 0, "comment": 1, "edit": 2, "manage": 3}


def doc_access(user_id: uuid.UUID):
    """SQL condition: the user can open the document. Needs `Doc` and `Board` joined."""
    return or_(
        board_access(user_id),
        Doc.id.in_(select(DocShare.doc_id).where(DocShare.user_id == user_id)),
    )


def accessible_doc_ids(user_id: uuid.UUID):
    """Subquery of every document the user can open, including archived ones."""
    return select(Doc.id).join(Board, Board.id == Doc.board_id).where(doc_access(user_id))


def doc_roles(db: Session, docs: Iterable[Doc], user_id: uuid.UUID) -> dict[uuid.UUID, DocRole]:
    """The user's role on each document they can open."""
    docs = list(docs)
    if not docs:
        return {}
    board_ids = {doc.board_id for doc in docs}
    owned = set(
        db.scalars(select(Board.id).where(Board.id.in_(board_ids), Board.user_id == user_id)).all()
    )
    joined = set(
        db.scalars(
            select(BoardMember.board_id).where(
                BoardMember.board_id.in_(board_ids), BoardMember.user_id == user_id
            )
        ).all()
    )
    shares: dict[uuid.UUID, DocRole] = {
        doc_id: role
        for doc_id, role in db.execute(
            select(DocShare.doc_id, DocShare.role).where(
                DocShare.doc_id.in_([doc.id for doc in docs]), DocShare.user_id == user_id
            )
        ).all()
    }
    roles: dict[uuid.UUID, DocRole] = {}
    for doc in docs:
        if doc.board_id in owned or (doc.board_id in joined and doc.created_by_user_id == user_id):
            roles[doc.id] = "manage"
        elif doc.id in shares:
            roles[doc.id] = shares[doc.id]
        elif doc.board_id in joined:
            roles[doc.id] = doc.board_role  # type: ignore[assignment]
    return roles


def _require(allowed: bool, message: str) -> None:
    if not allowed:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=message)


def require_active(doc: Doc) -> None:
    if doc.archived_at is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Archived documents are read-only. Restore the document first.",
        )


def _require_unprotected(protected: bool, message: str) -> None:
    if protected:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=message)


def can_edit_page(doc: Doc, page: DocPage, role: str) -> bool:
    """Whether this role can change the page right now. The same rules as `edit` below."""
    return (
        _RANK[role] >= _RANK["edit"]
        and doc.archived_at is None
        and doc.protected_at is None
        and page.protected_at is None
    )


def find_page_access(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID
) -> tuple[DocPage, Doc, DocRole] | None:
    """What a live session needs to check again and again. None if the user cannot open the page."""
    row = db.execute(
        select(DocPage, Doc)
        .join(Doc, Doc.id == DocPage.doc_id)
        .join(Board, Board.id == Doc.board_id)
        .where(DocPage.id == page_id, doc_access(user_id))
        .execution_options(populate_existing=True)
    ).first()
    if row is None:
        return None
    page, doc = row
    role = doc_roles(db, [doc], user_id).get(doc.id)
    return (page, doc, role) if role else None


def get_doc_for_user(
    db: Session,
    user_id: uuid.UUID,
    doc_id: uuid.UUID,
    *,
    comment: bool = False,
    edit: bool = False,
    manage: bool = False,
    lock: bool = False,
) -> tuple[Doc, DocRole]:
    """The document and the user's role on it.

    Pass what the user is about to do. `comment` and `edit` also need the document not to be
    archived, and `edit` needs it not to be protected. `lock` makes other changes to the document and its pages wait until this one is
    finished, so they always see its result. Every change to a page takes this lock first.
    """
    query = (
        select(Doc)
        .join(Board, Board.id == Doc.board_id)
        .where(Doc.id == doc_id, doc_access(user_id))
    )
    if lock:
        query = query.with_for_update(of=Doc).execution_options(populate_existing=True)
    doc = db.scalar(query)
    role = doc_roles(db, [doc], user_id).get(doc.id) if doc is not None else None
    if doc is None or role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    if comment:
        _require(_RANK[role] >= _RANK["comment"], "You need comment access to this document")
        require_active(doc)
    if edit:
        _require(_RANK[role] >= _RANK["edit"], "You need edit access to this document")
        require_active(doc)
        _require_unprotected(
            doc.protected_at is not None,
            "This document is protected. Someone who manages it can turn this off.",
        )
    if manage:
        _require(role == "manage", "Only people who manage this document can do this")
    return doc, role


def get_page_for_user(
    db: Session,
    user_id: uuid.UUID,
    page_id: uuid.UUID,
    *,
    comment: bool = False,
    edit: bool = False,
    manage: bool = False,
    lock: bool = False,
) -> tuple[DocPage, Doc]:
    """A page and its document, with the same checks as `get_doc_for_user`."""
    doc_id = db.scalar(
        select(DocPage.doc_id).where(
            DocPage.id == page_id, DocPage.doc_id.in_(accessible_doc_ids(user_id))
        )
    )
    if doc_id is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found")
    doc, _role = get_doc_for_user(
        db, user_id, doc_id, comment=comment, edit=edit, manage=manage, lock=lock
    )
    # Read again after taking the lock: the page may have been changed or deleted while waiting.
    page = db.scalar(
        select(DocPage).where(DocPage.id == page_id).execution_options(populate_existing=True)
    )
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found")
    if page.doc_id != doc.id:
        # It moved to another document in the meantime, so check access to that one instead.
        return get_page_for_user(
            db, user_id, page_id, comment=comment, edit=edit, manage=manage, lock=lock
        )
    if edit:
        _require_unprotected(
            page.protected_at is not None,
            "This page is protected. Someone who manages the document can turn this off.",
        )
    return page, doc
