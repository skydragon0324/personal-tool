"""Docs: live editing, page styles, wikis, templates, protection, synced blocks and passage comments.

Keeps all existing content. A page's shared document is made from that content the first time the
page is opened for live editing.

The downgrade keeps pages, but deletes synced blocks and everything else this migration adds.
Content that uses the new blocks cannot be edited by the older version of the app.

Revision ID: 027_docs_live
Revises: 026_docs
Create Date: 2026-12-01
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "027_docs_live"
down_revision: Union[str, None] = "026_docs"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

UUID = postgresql.UUID(as_uuid=True)
OLD_KINDS = (
    "kind IN ('daily_digest', 'schedule_start', 'task_reminder', 'board_shared', 'task_assigned', "
    "'task_overdue', 'doc_shared', 'doc_mention')"
)
NEW_KINDS = (
    "kind IN ('daily_digest', 'schedule_start', 'task_reminder', 'board_shared', 'task_assigned', "
    "'task_overdue', 'doc_shared', 'doc_mention', 'doc_assigned')"
)


def _now(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def upgrade() -> None:
    op.add_column(
        "docs", sa.Column("is_wiki", sa.Boolean(), nullable=False, server_default=sa.text("false"))
    )
    op.add_column("docs", sa.Column("template_kind", sa.String(length=10), nullable=True))
    op.add_column("docs", sa.Column("protected_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint(
        "ck_docs_template_kind", "docs", "template_kind IS NULL OR template_kind IN ('doc', 'page')"
    )

    op.add_column(
        "doc_pages",
        sa.Column("kind", sa.String(length=10), nullable=False, server_default=sa.text("'page'")),
    )
    op.create_check_constraint("ck_doc_pages_kind", "doc_pages", "kind IN ('page', 'synced')")
    op.add_column(
        "doc_pages",
        sa.Column(
            "home_page_id", UUID, sa.ForeignKey("doc_pages.id", ondelete="SET NULL"), nullable=True
        ),
    )
    op.create_index("ix_doc_pages_home_page_id", "doc_pages", ["home_page_id"])
    op.add_column(
        "doc_pages",
        sa.Column("subtitle", sa.String(length=300), nullable=False, server_default=sa.text("''")),
    )
    op.add_column("doc_pages", sa.Column("icon", sa.String(length=16), nullable=True))
    op.add_column("doc_pages", sa.Column("cover", sa.String(length=80), nullable=True))
    op.add_column(
        "doc_pages",
        sa.Column("style", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
    )
    op.add_column("doc_pages", sa.Column("protected_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "doc_pages",
        sa.Column("format_version", sa.Integer(), nullable=False, server_default=sa.text("1")),
    )
    op.add_column(
        "doc_pages",
        sa.Column(
            "created_by_user_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True
        ),
    )

    op.create_table(
        "doc_page_states",
        sa.Column(
            "page_id",
            UUID,
            sa.ForeignKey("doc_pages.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column("state", sa.LargeBinary(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
        _now("updated_at"),
    )

    op.create_table(
        "doc_page_contributors",
        sa.Column(
            "page_id",
            UUID,
            sa.ForeignKey("doc_pages.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column(
            "user_id",
            UUID,
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        _now("edited_at"),
    )
    # Who has edited the existing pages, and who created them, from their history.
    op.execute(
        """
        INSERT INTO doc_page_contributors (page_id, user_id, edited_at)
        SELECT page_id, user_id, max(updated_at) FROM doc_page_revisions
        WHERE user_id IS NOT NULL AND kind <> 'conflict'
        GROUP BY page_id, user_id
        """
    )
    op.execute(
        """
        UPDATE doc_pages SET created_by_user_id = first.user_id
        FROM (
            SELECT DISTINCT ON (page_id) page_id, user_id FROM doc_page_revisions
            WHERE kind = 'created' ORDER BY page_id, created_at
        ) AS first
        WHERE first.page_id = doc_pages.id
        """
    )
    op.add_column(
        "doc_page_revisions",
        sa.Column(
            "contributor_ids",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )

    # A link made by hand, as well as or instead of a reference in the page's content.
    op.add_column(
        "doc_page_tasks",
        sa.Column("mentioned", sa.Boolean(), nullable=False, server_default=sa.text("true")),
    )
    op.add_column(
        "doc_page_tasks",
        sa.Column("linked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )

    # Other documents that use a file, after a page that uses it moved there.
    op.create_table(
        "doc_attachment_docs",
        sa.Column(
            "attachment_id",
            UUID,
            sa.ForeignKey("doc_attachments.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column(
            "doc_id",
            UUID,
            sa.ForeignKey("docs.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
    )
    op.create_index("ix_doc_attachment_docs_doc_id", "doc_attachment_docs", ["doc_id"])

    for name in ("anchor_start", "anchor_end", "anchor_text"):
        op.add_column("doc_comments", sa.Column(name, sa.Text(), nullable=True))
    op.add_column(
        "doc_comments",
        sa.Column(
            "assignee_user_id", UUID, sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True
        ),
    )

    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint("ck_notifications_kind", "notifications", NEW_KINDS)


def downgrade() -> None:
    op.execute("DELETE FROM notifications WHERE kind = 'doc_assigned'")
    op.drop_constraint("ck_notifications_kind", "notifications", type_="check")
    op.create_check_constraint("ck_notifications_kind", "notifications", OLD_KINDS)
    for name in ("assignee_user_id", "anchor_text", "anchor_end", "anchor_start"):
        op.drop_column("doc_comments", name)
    op.drop_table("doc_attachment_docs")
    op.execute("DELETE FROM doc_page_tasks WHERE NOT mentioned")
    op.drop_column("doc_page_tasks", "linked")
    op.drop_column("doc_page_tasks", "mentioned")
    op.drop_column("doc_page_revisions", "contributor_ids")
    op.drop_table("doc_page_contributors")
    op.drop_table("doc_page_states")
    # The older version would show these as ordinary pages.
    op.execute("DELETE FROM doc_pages WHERE kind = 'synced'")
    for name in (
        "created_by_user_id",
        "format_version",
        "protected_at",
        "style",
        "cover",
        "icon",
        "subtitle",
    ):
        op.drop_column("doc_pages", name)
    op.drop_index("ix_doc_pages_home_page_id", table_name="doc_pages")
    op.drop_column("doc_pages", "home_page_id")
    op.drop_constraint("ck_doc_pages_kind", "doc_pages", type_="check")
    op.drop_column("doc_pages", "kind")
    # The older version would list templates as ordinary documents.
    op.execute("DELETE FROM docs WHERE template_kind IS NOT NULL")
    op.drop_constraint("ck_docs_template_kind", "docs", type_="check")
    op.drop_column("docs", "protected_at")
    op.drop_column("docs", "template_kind")
    op.drop_column("docs", "is_wiki")
