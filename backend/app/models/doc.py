from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

# `updated_at` is set by the services rather than `onupdate`: reordering pages is not an edit.


class Doc(Base):
    """A document on a board. See `doc_access.py` for who can do what."""

    __tablename__ = "docs"
    __table_args__ = (
        CheckConstraint("board_role IN ('view', 'comment', 'edit')", name="ck_docs_board_role"),
        CheckConstraint(
            "template_kind IS NULL OR template_kind IN ('doc', 'page')", name="ck_docs_template_kind"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    board_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("boards.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    # What the board's members can do, unless they have their own `DocShare`.
    board_role: Mapped[str] = mapped_column(
        String(10), nullable=False, default="edit", server_default=text("'edit'")
    )
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # A document people should treat as the place to find something out.
    is_wiki: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    # Set for templates: one made from a whole document, or from a page and its subpages.
    template_kind: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # While this is set, nobody can edit the document or its pages. Commenting still works.
    protected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocShare(Base):
    """One person's access to a document. It replaces the board's access for that person."""

    __tablename__ = "doc_shares"
    __table_args__ = (
        CheckConstraint("role IN ('view', 'comment', 'edit')", name="ck_doc_shares_role"),
    )

    doc_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("docs.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[str] = mapped_column(String(10), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocFavorite(Base):
    __tablename__ = "doc_favorites"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    doc_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("docs.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class DocPage(Base):
    """A page of a document, or the content of a synced block. Its id never changes.

    A synced block is kept as a page that is not in the page tree. It gets live editing, history and
    access checks in the same way, and its document decides who can see it.
    """

    __tablename__ = "doc_pages"
    __table_args__ = (
        Index("ix_doc_pages_doc_parent_position", "doc_id", "parent_page_id", "position"),
        CheckConstraint("kind IN ('page', 'synced')", name="ck_doc_pages_kind"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doc_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("docs.id", ondelete="CASCADE"), nullable=False
    )
    parent_page_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_pages.id", ondelete="CASCADE"), nullable=True, index=True
    )
    kind: Mapped[str] = mapped_column(
        String(10), nullable=False, default="page", server_default=text("'page'")
    )
    # For a synced block, the page it was made on.
    home_page_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("doc_pages.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # Order among the pages with the same parent.
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    subtitle: Mapped[str] = mapped_column(
        String(300), nullable=False, default="", server_default=text("''")
    )
    # One emoji.
    icon: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # A colour name, or "attachment:" and the id of an image.
    cover: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # {"font": ..., "size": ..., "width": ...}. A missing one is the default.
    style: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    protected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # A cleaned copy of the shared document (see `DocPageState`), for reading, search and exports.
    content: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    # The oldest editor version that can show the content. See `needs_format`.
    format_version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    content_text: Mapped[str] = mapped_column(
        Text, nullable=False, default="", server_default=text("''")
    )
    # Goes up with each change to the title or content, so a save based on an older one is refused.
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default=text("1"))
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    updated_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocPageState(Base):
    """A page's shared (Yjs) document. It is made from the page the first time it is edited live."""

    __tablename__ = "doc_page_states"

    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_pages.id", ondelete="CASCADE"), primary_key=True
    )
    state: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    # Goes up with every change, so a live session can tell that something else changed it.
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default=text("1"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocPageContributor(Base):
    """Someone who has edited a page."""

    __tablename__ = "doc_page_contributors"

    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_pages.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    edited_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocPageRevision(Base):
    """A saved state of a page. The newest one that is not a `conflict` always matches the page."""

    __tablename__ = "doc_page_revisions"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('created', 'edit', 'restore', 'conflict')", name="ck_doc_page_revisions_kind"
        ),
        Index("ix_doc_page_revisions_page_created", "page_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_pages.id", ondelete="CASCADE"), nullable=False
    )
    # The page version saved here. For a `conflict`, the version the page had at the time.
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    content: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True), nullable=True)
    # Everyone whose edits are in this version, when several people edited it together.
    contributor_ids: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocPageTask(Base):
    """A task related to a page: referenced in its content, linked by hand, or both.

    `mentioned` is kept in step with the content on every save. Saving never changes `linked`.
    """

    __tablename__ = "doc_page_tasks"

    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_pages.id", ondelete="CASCADE"), primary_key=True
    )
    task_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    mentioned: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    linked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )


class DocAttachmentDoc(Base):
    """Another document that uses a file, because a page that uses it was moved there."""

    __tablename__ = "doc_attachment_docs"

    attachment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_attachments.id", ondelete="CASCADE"), primary_key=True
    )
    doc_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("docs.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class DocAttachment(Base):
    """An image or file in a document. It belongs to the document, so deleting a page keeps it."""

    __tablename__ = "doc_attachments"
    __table_args__ = (UniqueConstraint("storage_key", name="uq_doc_attachments_storage_key"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doc_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("docs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(512), nullable=False)
    content_type: Mapped[str] = mapped_column(String(120), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocComment(Base):
    """A comment on a page. Replies point to the first comment of their thread."""

    __tablename__ = "doc_comments"
    __table_args__ = (Index("ix_doc_comments_page_created", "page_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_pages.id", ondelete="CASCADE"), nullable=False
    )
    parent_comment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("doc_comments.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    author_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    body: Mapped[str] = mapped_column(Text, nullable=False)
    # Only set on the first comment of a thread about a passage. The positions are Yjs relative
    # positions, which follow the text as it is edited. The text is what was selected.
    anchor_start: Mapped[str | None] = mapped_column(Text, nullable=True)
    anchor_end: Mapped[str | None] = mapped_column(Text, nullable=True)
    anchor_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Only set on the first comment of a thread.
    assignee_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # Only set on the first comment of a thread.
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DocCommentMention(Base):
    __tablename__ = "doc_comment_mentions"

    comment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doc_comments.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
