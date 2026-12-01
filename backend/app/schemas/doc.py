from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field, field_validator

from app.schemas.auth import validate_login_id

ShareRole = Literal["view", "comment", "edit"]
DocRole = Literal["view", "comment", "edit", "manage"]
RevisionKind = Literal["created", "edit", "restore", "conflict"]
TemplateKind = Literal["doc", "page"]
Font = Literal["sans", "serif", "mono"]
TextSize = Literal["small", "normal", "large"]
PageWidth = Literal["default", "full"]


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
    # Who created it. Empty if their account was deleted.
    owner_name: str | None
    role: DocRole
    is_favorite: bool
    is_wiki: bool
    is_protected: bool
    # Only set for templates.
    template_kind: TemplateKind | None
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
    icon: str | None
    is_protected: bool
    version: int


class DocDetail(DocRead):
    # Every page. Put them in a tree with `parent_page_id`, ordered by `position`.
    pages: list[DocPageSummary]


class CreateOnce(BaseModel):
    """Makes it safe to send a request to create something again."""

    # Any id that is new for each document. If you get no reply, send the same request with the same
    # id again. If the first one worked, you get that document instead of a second one.
    request_id: uuid.UUID | None = None


class DocCreate(CreateOnce):
    board_id: uuid.UUID
    title: Title
    first_page_title: Title = "Untitled page"


class DocUpdate(BaseModel):
    title: Title


class DocSettings(BaseModel):
    """Fields you leave out stay the same."""

    is_wiki: bool | None = None
    is_protected: bool | None = None


class DocTypography(BaseModel):
    font: Font
    size: TextSize


class DocTemplateCreate(BaseModel):
    title: Title
    # The board the template goes on. Its members can use the template.
    board_id: uuid.UUID
    # Make a page template from this page and its subpages, instead of the whole document.
    page_id: uuid.UUID | None = None


class DocFromTemplate(CreateOnce):
    title: Title
    board_id: uuid.UUID


class PageFromTemplate(BaseModel):
    template_id: uuid.UUID
    parent_page_id: uuid.UUID | None = None


class DocDuplicate(BaseModel):
    # The board the copy goes on.
    board_id: uuid.UUID


class DocContributor(BaseModel):
    id: uuid.UUID
    display_name: str


class PageStyle(BaseModel):
    """Anything left out is the default: sans, normal and default width."""

    font: Font | None = None
    size: TextSize | None = None
    width: PageWidth | None = None


class DocPageRead(DocPageSummary):
    doc_id: uuid.UUID
    # `synced` is the content of a synced block. It is not in the page tree.
    kind: Literal["page", "synced"]
    # For a synced block, the page it was made on. Empty if that page was deleted.
    home_page_id: uuid.UUID | None
    subtitle: str
    # A colour name, or `attachment:` and the id of an image in the document.
    cover: str | None
    style: PageStyle
    # The oldest editor version that can show the content.
    format_version: int
    # Your role on the document.
    role: DocRole
    # Whether you can change the page now. False if it, or its document, is archived or protected.
    can_edit: bool
    author_name: str | None
    # Everyone who has edited the page, latest first.
    contributors: list[DocContributor]
    content: dict[str, Any] | None
    updated_by_name: str | None
    created_at: datetime
    updated_at: datetime


class DocPageCreate(BaseModel):
    title: Title
    parent_page_id: uuid.UUID | None = None
    content: dict[str, Any] | None = None


class DocPageUpdate(BaseModel):
    """Fields you leave out stay the same."""

    # The version your changes are based on. If the page has changed since, the save is refused.
    expected_version: int = Field(ge=1)
    title: Title | None = None
    subtitle: str | None = Field(default=None, max_length=300)
    content: dict[str, Any] | None = None
    # The editor version that made the content. It must be at least the page's `format_version`.
    format_version: int = Field(default=1, ge=1)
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


class DocPageMoveToDoc(BaseModel):
    doc_id: uuid.UUID
    parent_page_id: uuid.UUID | None = None


class DocPageSettings(BaseModel):
    """How a page looks. Fields you leave out stay the same, and null removes the icon or cover."""

    icon: str | None = Field(default=None, min_length=1, max_length=16)
    cover: str | None = Field(default=None, max_length=80, pattern=r"^([a-z]{2,20}|attachment:[0-9a-f-]{36})$")
    style: PageStyle | None = None


class DocPageProtection(BaseModel):
    is_protected: bool


class SyncedBlockCreate(BaseModel):
    content: dict[str, Any]


class DocRevisionSummary(BaseModel):
    id: uuid.UUID
    version: int
    # `conflict`: edits that could not be saved, kept here instead.
    kind: RevisionKind
    title: str
    user_name: str | None
    # Everyone whose edits are in this version. `user_name` is first.
    contributor_names: list[str]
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
    # The passage the thread is about, if it has one: its ends, and the text that was selected.
    # The ends are Yjs relative positions, which follow the text as it is edited.
    anchor_start: str | None
    anchor_end: str | None
    anchor_text: str | None
    assignee: DocCommentPerson | None
    mentions: list[DocCommentPerson]
    resolved_at: datetime | None
    resolved_by_name: str | None
    created_at: datetime


class DocCommentAnchor(BaseModel):
    start: str = Field(min_length=1, max_length=500, pattern=r"^[A-Za-z0-9+/=]+$")
    end: str = Field(min_length=1, max_length=500, pattern=r"^[A-Za-z0-9+/=]+$")
    text: str = Field(min_length=1, max_length=2000)


class DocCommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=5000)
    parent_comment_id: uuid.UUID | None = None
    mention_user_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)
    # Only for the first comment of a thread.
    anchor: DocCommentAnchor | None = None
    assignee_user_id: uuid.UUID | None = None

    @field_validator("body")
    @classmethod
    def _body(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Comment is required")
        return cleaned


class DocCommentUpdate(BaseModel):
    """Fields you leave out stay the same."""

    resolved: bool | None = None
    # Null removes the assignee.
    assignee_user_id: uuid.UUID | None = None


class DocAttachmentRead(BaseModel):
    id: uuid.UUID
    original_name: str
    content_type: str
    size_bytes: int
    download_url: str


class TaskReference(BaseModel):
    """A task's current title and status."""

    id: uuid.UUID
    title: str
    board_id: uuid.UUID
    status_name: str
    status_color: str
    is_done: bool


class DocPageTaskRead(TaskReference):
    # It is referenced in the page's content.
    mentioned: bool
    # Someone linked it to the page by hand.
    linked: bool


class PageReference(BaseModel):
    """A page's current title and document."""

    id: uuid.UUID
    title: str
    icon: str | None
    doc_id: uuid.UUID
    doc_title: str


class TaskDocPage(BaseModel):
    """A page related to a task."""

    page_id: uuid.UUID
    page_title: str
    doc_id: uuid.UUID
    doc_title: str
    # Someone linked them by hand. Otherwise, the task is only referenced in the page's content.
    linked: bool
