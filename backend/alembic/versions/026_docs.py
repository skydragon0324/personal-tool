"""Docs: documents with nested pages, sharing, comments, history, images and task links.

Only adds tables, and columns and kinds on notifications. Existing boards and tasks are unchanged.
The downgrade deletes every document; uploaded image files stay in the upload folder.

Revision ID: 026_docs
Revises: 025_remove_task_recurrence
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "026_docs"
down_revision: Union[str, None] = "025_remove_task_recurrence"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OLD_KINDS = (
    "kind IN ('daily_digest', 'schedule_start', 'task_reminder', 'board_shared', 'task_assigned', "
    "'task_overdue')"
)
NEW_KINDS = (
    "kind IN ('daily_digest', 'schedule_start', 'task_reminder', 'board_shared', 'task_assigned', "
    "'task_overdue', 'doc_shared', 'doc_mention')"
)


def _id() -> sa.Column:
    return sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False)


def _ref(name: str, target: str, *, nullable: bool = False, primary_key: bool = False) -> sa.Column:
    """A link to a row in `target`. This row is deleted together with it."""
    return sa.Column(
        name,
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey(f"{target}.id", ondelete="CASCADE"),
        nullable=nullable,
        primary_key=primary_key,
    )


def _person(name: str) -> sa.Column:
    """Who did something. It is cleared if the account is deleted."""
    return sa.Column(
        name,
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )


def _time(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def upgrade() -> None:
    op.create_table(
        "docs",
        _id(),
        _ref("board_id", "boards"),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("board_role", sa.String(length=10), nullable=False, server_default=sa.text("'edit'")),
        _person("created_by_user_id"),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        _time("created_at"),
        _time("updated_at"),
        sa.CheckConstraint("board_role IN ('view', 'comment', 'edit')", name="ck_docs_board_role"),
    )
    op.create_index("ix_docs_board_id", "docs", ["board_id"])

    op.create_table(
        "doc_shares",
        _ref("doc_id", "docs", primary_key=True),
        _ref("user_id", "users", primary_key=True),
        sa.Column("role", sa.String(length=10), nullable=False),
        _time("created_at"),
        sa.CheckConstraint("role IN ('view', 'comment', 'edit')", name="ck_doc_shares_role"),
    )
    op.create_index("ix_doc_shares_user_id", "doc_shares", ["user_id"])

    op.create_table(
        "doc_favorites",
        _ref("user_id", "users", primary_key=True),
        _ref("doc_id", "docs", primary_key=True),
    )
    op.create_index("ix_doc_favorites_doc_id", "doc_favorites", ["doc_id"])

    op.create_table(
        "doc_pages",
        _id(),
        _ref("doc_id", "docs"),
        _ref("parent_page_id", "doc_pages", nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("content", postgresql.JSONB(), nullable=True),
        sa.Column("content_text", sa.Text(), nullable=False, server_default=sa.text("''")),
        sa.Column("version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        _person("updated_by_user_id"),
        _time("created_at"),
        _time("updated_at"),
    )
    op.create_index(
        "ix_doc_pages_doc_parent_position", "doc_pages", ["doc_id", "parent_page_id", "position"]
    )
    op.create_index("ix_doc_pages_parent_page_id", "doc_pages", ["parent_page_id"])

    op.create_table(
        "doc_page_revisions",
        _id(),
        _ref("page_id", "doc_pages"),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("content", postgresql.JSONB(), nullable=True),
        _person("user_id"),
        _time("created_at"),
        _time("updated_at"),
        sa.CheckConstraint(
            "kind IN ('created', 'edit', 'restore', 'conflict')", name="ck_doc_page_revisions_kind"
        ),
    )
    op.create_index(
        "ix_doc_page_revisions_page_created", "doc_page_revisions", ["page_id", "created_at"]
    )

    op.create_table(
        "doc_page_tasks",
        _ref("page_id", "doc_pages", primary_key=True),
        _ref("task_id", "tasks", primary_key=True),
    )
    op.create_index("ix_doc_page_tasks_task_id", "doc_page_tasks", ["task_id"])

    op.create_table(
        "doc_attachments",
        _id(),
        _ref("doc_id", "docs"),
        sa.Column("original_name", sa.String(length=255), nullable=False),
        sa.Column("storage_key", sa.String(length=512), nullable=False),
        sa.Column("content_type", sa.String(length=120), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        _time("created_at"),
        sa.UniqueConstraint("storage_key", name="uq_doc_attachments_storage_key"),
    )
    op.create_index("ix_doc_attachments_doc_id", "doc_attachments", ["doc_id"])

    op.create_table(
        "doc_comments",
        _id(),
        _ref("page_id", "doc_pages"),
        _ref("parent_comment_id", "doc_comments", nullable=True),
        _person("author_user_id"),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        _person("resolved_by_user_id"),
        _time("created_at"),
    )
    op.create_index("ix_doc_comments_page_created", "doc_comments", ["page_id", "created_at"])
    op.create_index("ix_doc_comments_parent_comment_id", "doc_comments", ["parent_comment_id"])

    op.create_table(
        "doc_comment_mentions",
        _ref("comment_id", "doc_comments", primary_key=True),
        _ref("user_id", "users", primary_key=True),
    )

    op.add_column("notifications", _ref("doc_id", "docs", nullable=True))
    op.add_column("notifications", _ref("doc_page_id", "doc_pages", nullable=True))
    op.create_index("ix_notifications_doc_id", "notifications", ["doc_id"])
    op.create_index("ix_notifications_doc_page_id", "notifications", ["doc_page_id"])
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint("ck_notifications_kind", "notifications", NEW_KINDS)


def downgrade() -> None:
    op.execute("DELETE FROM notifications WHERE kind IN ('doc_shared', 'doc_mention')")
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint("ck_notifications_kind", "notifications", OLD_KINDS)
    op.drop_index("ix_notifications_doc_page_id", table_name="notifications")
    op.drop_index("ix_notifications_doc_id", table_name="notifications")
    op.drop_column("notifications", "doc_page_id")
    op.drop_column("notifications", "doc_id")
    for table in (
        "doc_comment_mentions",
        "doc_comments",
        "doc_attachments",
        "doc_page_tasks",
        "doc_page_revisions",
        "doc_pages",
        "doc_favorites",
        "doc_shares",
        "docs",
    ):
        op.drop_table(table)
