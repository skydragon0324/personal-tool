from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field, field_validator

from app.schemas.auth import validate_login_id

ShareRole = Literal["view", "comment", "edit"]
DocRole = Literal["view", "comment", "edit", "manage"]
RevisionKind = Literal["created", "edit", "restore", "conflict"]


def _clean_title(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Title is required")
    return cleaned


Title = Annotated[str, Field(min_length=1, max_length=160), AfterValidator(_clean_title)]


class DocMatch(BaseModel):
    """The page that matched a search, with the text around the match if its content matched."""

    page_id: uuid.UUID
    title: str
    snippet: str | None = None


class DocRead(BaseModel):
    id: uuid.UUID
    title: str
    # Empty when you can open the document but not its board.
    board_id: uuid.UUID | None
    board_name: str | None
    role: DocRole
    is_favorite: bool
    page_count: int
    archived_at: datetime | None
    created_at: datetime
    updated_at: datetime
    match: DocMatch | None = None


class DocPageSummary(BaseModel):
    """A page in the page tree, without its content."""

    id: uuid.UUID
    parent_page_id: uuid.UUID | None
    position: int
    title: str
    version: int


class DocDetail(DocRead):
    # Every page. Put them in a tree with `parent_page_id`, ordered by `position`.
    pages: list[DocPageSummary]


class DocCreate(BaseModel):
    board_id: uuid.UUID
    title: Title
    first_page_title: Title = "Untitled page"


class DocUpdate(BaseModel):
    title: Title


class DocDuplicate(BaseModel):
    # The board the copy goes on.
    board_id: uuid.UUID


class DocPageRead(DocPageSummary):
    doc_id: uuid.UUID
    content: dict[str, Any] | None
    updated_by_name: str | None
    created_at: datetime
    updated_at: datetime


class DocPageCreate(BaseModel):
    title: Title
    parent_page_id: uuid.UUID | None = None


class DocPageUpdate(BaseModel):
    """Fields you leave out stay the same."""

    # The version your changes are based on. If the page has changed since, the save is refused.
    expected_version: int = Field(ge=1)
    title: Title | None = None
    content: dict[str, Any] | None = None
    # Keeps the previous version in the history, even if you saved it moments ago.
    new_revision: bool = False

    @field_validator("title")
    @classmethod
    def _title(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("Title is required")
        return value


class DocPageMove(BaseModel):
    parent_page_id: uuid.UUID | None
    # The place among the pages there, not counting the moved page. 0 is first.
    position: int = Field(ge=0)


class DocRevisionSummary(BaseModel):
    id: uuid.UUID
    version: int
    # `conflict`: edits that could not be saved, kept here instead.
    kind: RevisionKind
    title: str
    user_name: str | None
    created_at: datetime
    updated_at: datetime


class DocRevisionRead(DocRevisionSummary):
    content: dict[str, Any] | None


class DocRevisionRestore(BaseModel):
    expected_version: int = Field(ge=1)


class DocConflictCopy(BaseModel):
    title: Title
    content: dict[str, Any] | None = None


class DocPerson(BaseModel):
    user_id: uuid.UUID
    display_name: str
    login_id: str
    role: DocRole
    on_board: bool
    # They have their own access, instead of the board's.
    has_share: bool


class DocPeople(BaseModel):
    """Everyone who can open the document."""

    board_role: ShareRole
    people: list[DocPerson]


class DocSharingUpdate(BaseModel):
    board_role: ShareRole


class DocShareInput(BaseModel):
    login_id: str
    role: ShareRole

    @field_validator("login_id")
    @classmethod
    def _login_id(cls, value: str) -> str:
        return validate_login_id(value)


class DocCommentPerson(BaseModel):
    id: uuid.UUID
    display_name: str


class DocCommentRead(BaseModel):
    id: uuid.UUID
    page_id: uuid.UUID
    # The first comment of the thread. Empty when this is the first comment.
    parent_comment_id: uuid.UUID | None
    author: DocCommentPerson | None
    body: str
    mentions: list[DocCommentPerson]
    resolved_at: datetime | None
    resolved_by_name: str | None
    created_at: datetime


class DocCommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=5000)
    parent_comment_id: uuid.UUID | None = None
    mention_user_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)

    @field_validator("body")
    @classmethod
    def _body(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Comment is required")
        return cleaned


class DocCommentUpdate(BaseModel):
    resolved: bool


class DocAttachmentRead(BaseModel):
    id: uuid.UUID
    original_name: str
    download_url: str


class TaskReference(BaseModel):
    """A task's current title and status."""

    id: uuid.UUID
    title: str
    board_id: uuid.UUID
    status_name: str
    status_color: str
    is_done: bool


class TaskDocPage(BaseModel):
    """A page that references a task."""

    page_id: uuid.UUID
    page_title: str
    doc_id: uuid.UUID
    doc_title: str
