from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, Query, Response, UploadFile, WebSocket, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.api.deps import CurrentUser
from app.db.session import get_db
from app.schemas.doc import (
    DocAttachmentRead,
    DocCommentCreate,
    DocCommentRead,
    DocCommentUpdate,
    DocConflictCopy,
    DocCreate,
    DocDetail,
    DocDuplicate,
    DocFromTemplate,
    DocPageCreate,
    DocPageMove,
    DocPageMoveToDoc,
    DocPageProtection,
    DocPageRead,
    DocPageSettings,
    DocPageTaskRead,
    DocPageUpdate,
    DocPeople,
    DocRead,
    DocRevisionRead,
    DocRevisionRestore,
    DocRevisionSummary,
    DocSettings,
    DocShareInput,
    DocSharingUpdate,
    DocTemplateCreate,
    DocTypography,
    DocUpdate,
    PageFromTemplate,
    PageReference,
    SyncedBlockCreate,
    TaskDocPage,
    TaskReference,
)
from app.services import (
    doc_comment_service,
    doc_export_service,
    doc_file_service,
    doc_link_service,
    doc_live,
    doc_page_service,
    doc_service,
)

router = APIRouter(tags=["docs"])


@router.get("/docs", response_model=list[DocRead])
def list_docs(
    user: CurrentUser,
    show: Literal["active", "favorites", "wikis", "templates", "archived"] = Query(default="active"),
    query: str | None = Query(default=None, max_length=100),
    board_id: UUID | None = Query(default=None),
    db: Session = Depends(get_db),
) -> list[DocRead]:
    """List the documents you can open. Templates are only in `templates` and `archived`. `query` searches document titles, page titles and page text. `board_id` only lists the documents on that board, which you must be able to open. Without it, documents on archived boards are left out."""
    return doc_service.list_docs(db, user.id, show, query, board_id)


@router.post("/docs", response_model=DocDetail, status_code=status.HTTP_201_CREATED)
def create_doc(payload: DocCreate, user: CurrentUser, db: Session = Depends(get_db)) -> DocDetail:
    """Create a document with one empty page on a board you own or are a member of."""
    return doc_service.create_doc(db, user.id, payload)


@router.get("/docs/{doc_id}", response_model=DocDetail)
def get_doc(doc_id: UUID, user: CurrentUser, db: Session = Depends(get_db)) -> DocDetail:
    """Get a document and its page tree, without the content of the pages."""
    return doc_service.get_doc(db, user.id, doc_id)


@router.patch("/docs/{doc_id}", response_model=DocDetail)
def update_doc(
    doc_id: UUID, payload: DocUpdate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocDetail:
    """Rename a document. Needs edit access."""
    return doc_service.update_doc(db, user.id, doc_id, payload)


@router.post("/docs/{doc_id}/duplicate", response_model=DocDetail, status_code=status.HTTP_201_CREATED)
def duplicate_doc(
    doc_id: UUID, payload: DocDuplicate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocDetail:
    """Copy a document's pages and images. Sharing, comments, history and favorites are not copied."""
    return doc_service.duplicate_doc(db, user.id, doc_id, payload)


@router.patch("/docs/{doc_id}/settings", response_model=DocDetail)
def update_doc_settings(
    doc_id: UUID, payload: DocSettings, user: CurrentUser, db: Session = Depends(get_db)
) -> DocDetail:
    """Make a document a wiki, or protect it. Nobody can edit a protected document, but people can still comment. Only people who manage the document can do this."""
    return doc_service.update_settings(db, user.id, doc_id, payload)


@router.post("/docs/{doc_id}/typography", response_model=DocDetail)
def apply_typography(
    doc_id: UUID, payload: DocTypography, user: CurrentUser, db: Session = Depends(get_db)
) -> DocDetail:
    """Give every page that is not protected the same font and text size. Page widths do not change. Needs edit access."""
    return doc_page_service.apply_typography(db, user.id, doc_id, payload)


@router.post(
    "/docs/{doc_id}/templates", response_model=DocDetail, status_code=status.HTTP_201_CREATED
)
def create_template(
    doc_id: UUID, payload: DocTemplateCreate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocDetail:
    """Save a copy of a document, or of one page and its subpages, as a template."""
    return doc_service.create_template(db, user.id, doc_id, payload)


@router.post(
    "/doc-templates/{template_id}/docs",
    response_model=DocDetail,
    status_code=status.HTTP_201_CREATED,
)
def create_from_template(
    template_id: UUID,
    payload: DocFromTemplate,
    user: CurrentUser,
    db: Session = Depends(get_db),
) -> DocDetail:
    """Create a document from a template you can open."""
    return doc_service.create_from_template(db, user.id, template_id, payload)


@router.post(
    "/docs/{doc_id}/pages/from-template",
    response_model=DocPageRead,
    status_code=status.HTTP_201_CREATED,
)
def add_from_template(
    doc_id: UUID, payload: PageFromTemplate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPageRead:
    """Add copies of a template's pages to a document, and get the first one. Needs edit access to the document."""
    return doc_page_service.add_from_template(db, user.id, doc_id, payload)


@router.get("/docs/{doc_id}/export")
def export_doc(
    doc_id: UUID,
    user: CurrentUser,
    format: Literal["html", "markdown"] = Query(),
    db: Session = Depends(get_db),
) -> Response:
    """Download all of a document's pages as one file. Tasks, pages and synced blocks you cannot open are not included."""
    return doc_export_service.export_doc(db, user.id, doc_id, format)


@router.get("/doc-pages/{page_id}/export")
def export_page(
    page_id: UUID,
    user: CurrentUser,
    format: Literal["html", "markdown"] = Query(),
    db: Session = Depends(get_db),
) -> Response:
    """Download one page as a file. Tasks, pages and synced blocks you cannot open are not included."""
    return doc_export_service.export_page(db, user.id, page_id, format)


@router.post("/docs/{doc_id}/archive", response_model=DocDetail)
def archive_doc(doc_id: UUID, user: CurrentUser, db: Session = Depends(get_db)) -> DocDetail:
    """Archive a document, which makes it read-only. Only people who manage it can do this."""
    return doc_service.set_archived(db, user.id, doc_id, True)


@router.post("/docs/{doc_id}/restore", response_model=DocDetail)
def restore_doc(doc_id: UUID, user: CurrentUser, db: Session = Depends(get_db)) -> DocDetail:
    """Restore an archived document. Only people who manage it can do this."""
    return doc_service.set_archived(db, user.id, doc_id, False)


@router.put("/docs/{doc_id}/favorite", status_code=status.HTTP_204_NO_CONTENT)
def add_favorite(doc_id: UUID, user: CurrentUser, db: Session = Depends(get_db)) -> Response:
    """Add a document to your favorites. Other people do not see this."""
    doc_service.set_favorite(db, user.id, doc_id, True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/docs/{doc_id}/favorite", status_code=status.HTTP_204_NO_CONTENT)
def remove_favorite(doc_id: UUID, user: CurrentUser, db: Session = Depends(get_db)) -> Response:
    """Remove a document from your favorites."""
    doc_service.set_favorite(db, user.id, doc_id, False)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/docs/{doc_id}/people", response_model=DocPeople)
def list_people(doc_id: UUID, user: CurrentUser, db: Session = Depends(get_db)) -> DocPeople:
    """List everyone who can open a document, and their roles."""
    return doc_service.list_people(db, user.id, doc_id)


@router.patch("/docs/{doc_id}/sharing", response_model=DocPeople)
def update_sharing(
    doc_id: UUID, payload: DocSharingUpdate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPeople:
    """Set what board members can do. Only people who manage the document can do this."""
    return doc_service.update_sharing(db, user.id, doc_id, payload)


@router.put("/docs/{doc_id}/shares", response_model=DocPeople)
def share_doc(
    doc_id: UUID, payload: DocShareInput, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPeople:
    """Give one person their own access, or change it. Only people who manage the document can do this."""
    return doc_service.share_doc(db, user.id, doc_id, payload)


@router.delete("/docs/{doc_id}/shares/{person_id}", response_model=DocPeople)
def remove_share(
    doc_id: UUID, person_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPeople:
    """Remove someone's own access. Board members get the board's access again. Only people who manage the document can do this."""
    return doc_service.remove_share(db, user.id, doc_id, person_id)


@router.post(
    "/docs/{doc_id}/attachments",
    response_model=DocAttachmentRead,
    status_code=status.HTTP_201_CREATED,
)
async def upload_image(
    doc_id: UUID,
    user: CurrentUser,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
) -> DocAttachmentRead:
    """Upload a PNG, JPEG, GIF or WebP image for use in a document's pages. Needs edit access."""
    return await doc_file_service.upload_image(db, user.id, doc_id, file)


@router.post(
    "/docs/{doc_id}/files", response_model=DocAttachmentRead, status_code=status.HTTP_201_CREATED
)
async def upload_file(
    doc_id: UUID,
    user: CurrentUser,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
) -> DocAttachmentRead:
    """Upload a file to attach to a document's pages. The same kinds of file as for tasks are allowed. Needs edit access."""
    return await doc_file_service.upload_file(db, user.id, doc_id, file)


@router.get("/doc-attachments/{attachment_id}/download")
def download_image(
    attachment_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> FileResponse:
    """Download an image or file. You must be able to open a document that uses it."""
    return doc_file_service.download(db, user.id, attachment_id)


@router.post(
    "/docs/{doc_id}/pages", response_model=DocPageRead, status_code=status.HTTP_201_CREATED
)
def create_page(
    doc_id: UUID, payload: DocPageCreate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPageRead:
    """Add an empty page or subpage after the others in the same place. Needs edit access."""
    return doc_page_service.create_page(db, user.id, doc_id, payload)


@router.get("/doc-pages/{page_id}", response_model=DocPageRead)
def get_page(page_id: UUID, user: CurrentUser, db: Session = Depends(get_db)) -> DocPageRead:
    """Get a page and its content."""
    return doc_page_service.get_page(db, user.id, page_id)


@router.patch("/doc-pages/{page_id}", response_model=DocPageRead)
def update_page(
    page_id: UUID, payload: DocPageUpdate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPageRead:
    """Save a page's title or content. Needs edit access. If the page has changed since `expected_version`, nothing is saved and the response is 409."""
    return doc_page_service.update_page(db, user.id, page_id, payload)


@router.delete("/doc-pages/{page_id}", response_model=DocDetail)
def delete_page(
    page_id: UUID,
    user: CurrentUser,
    children: Literal["move", "delete"] = Query(default="move"),
    db: Session = Depends(get_db),
) -> DocDetail:
    """Permanently delete a page with its comments and history. Its subpages take its place, or are deleted too with `children=delete`. Needs edit access."""
    return doc_page_service.delete_page(db, user.id, page_id, children)


@router.post("/doc-pages/{page_id}/move", response_model=DocDetail)
def move_page(
    page_id: UUID, payload: DocPageMove, user: CurrentUser, db: Session = Depends(get_db)
) -> DocDetail:
    """Move a page and its subpages to another place in the same document. Needs edit access."""
    return doc_page_service.move_page(db, user.id, page_id, payload)


@router.post("/doc-pages/{page_id}/move-to-doc", response_model=DocDetail)
def move_page_to_doc(
    page_id: UUID, payload: DocPageMoveToDoc, user: CurrentUser, db: Session = Depends(get_db)
) -> DocDetail:
    """Move a page and its subpages to the end of another document, and get that document. Page ids do not change. Needs edit access to both documents."""
    return doc_page_service.move_page_to_doc(db, user.id, page_id, payload)


@router.patch("/doc-pages/{page_id}/settings", response_model=DocPageRead)
def update_page_settings(
    page_id: UUID, payload: DocPageSettings, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPageRead:
    """Change a page's icon, cover, font, text size or width. Needs edit access."""
    return doc_page_service.update_settings(db, user.id, page_id, payload)


@router.put("/doc-pages/{page_id}/protection", response_model=DocPageRead)
def set_page_protected(
    page_id: UUID, payload: DocPageProtection, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPageRead:
    """Protect one page, or stop protecting it. Its subpages are not affected. Only people who manage the document can do this."""
    return doc_page_service.set_page_protected(db, user.id, page_id, payload.is_protected)


@router.post(
    "/doc-pages/{page_id}/synced-blocks",
    response_model=DocPageRead,
    status_code=status.HTTP_201_CREATED,
)
def create_synced_block(
    page_id: UUID, payload: SyncedBlockCreate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPageRead:
    """Create the shared content of a synced block. Read and edit it like a page, using the id in the response. Needs edit access."""
    return doc_page_service.create_synced_block(db, user.id, page_id, payload)


@router.get("/doc-pages/{page_id}/tasks", response_model=list[DocPageTaskRead])
def list_page_tasks(
    page_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> list[DocPageTaskRead]:
    """List the tasks that a page references or is linked to. Tasks you cannot open are left out."""
    return doc_link_service.list_page_tasks(db, user.id, page_id)


@router.put("/doc-pages/{page_id}/tasks/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def link_task(
    page_id: UUID, task_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> Response:
    """Link a task you can open to a page. Needs edit access to the page."""
    doc_link_service.link_task(db, user.id, page_id, task_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/doc-pages/{page_id}/tasks/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def unlink_task(
    page_id: UUID, task_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> Response:
    """Remove a link made by hand. References in the page's content are not changed. Needs edit access to the page."""
    doc_link_service.unlink_task(db, user.id, page_id, task_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/doc-pages/{page_id}/duplicate",
    response_model=DocPageRead,
    status_code=status.HTTP_201_CREATED,
)
def duplicate_page(
    page_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> DocPageRead:
    """Copy a page and its subpages, right after the original. Needs edit access."""
    return doc_page_service.duplicate_page(db, user.id, page_id)


@router.get("/doc-pages/{page_id}/revisions", response_model=list[DocRevisionSummary])
def list_revisions(
    page_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> list[DocRevisionSummary]:
    """List a page's saved versions, newest first. Needs edit access."""
    return doc_page_service.list_revisions(db, user.id, page_id)


@router.get("/doc-pages/{page_id}/revisions/{revision_id}", response_model=DocRevisionRead)
def get_revision(
    page_id: UUID, revision_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> DocRevisionRead:
    """Get one saved version of a page and its content. Needs edit access."""
    return doc_page_service.get_revision(db, user.id, page_id, revision_id)


@router.post("/doc-pages/{page_id}/revisions/{revision_id}/restore", response_model=DocPageRead)
def restore_revision(
    page_id: UUID,
    revision_id: UUID,
    payload: DocRevisionRestore,
    user: CurrentUser,
    db: Session = Depends(get_db),
) -> DocPageRead:
    """Restore a saved version as a new version. The one it replaces stays in the history. Needs edit access."""
    return doc_page_service.restore_revision(db, user.id, page_id, revision_id, payload)


@router.post(
    "/doc-pages/{page_id}/conflict-copies",
    response_model=DocRevisionRead,
    status_code=status.HTTP_201_CREATED,
)
def save_conflict_copy(
    page_id: UUID, payload: DocConflictCopy, user: CurrentUser, db: Session = Depends(get_db)
) -> DocRevisionRead:
    """Keep edits that conflict with the saved page in its history, without changing the page. Needs edit access."""
    return doc_page_service.save_conflict_copy(db, user.id, page_id, payload)


@router.get("/doc-pages/{page_id}/comments", response_model=list[DocCommentRead])
def list_comments(
    page_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> list[DocCommentRead]:
    """List a page's comments and replies, oldest first."""
    return doc_comment_service.list_comments(db, user.id, page_id)


@router.post(
    "/doc-pages/{page_id}/comments",
    response_model=DocCommentRead,
    status_code=status.HTTP_201_CREATED,
)
def create_comment(
    page_id: UUID, payload: DocCommentCreate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocCommentRead:
    """Comment on a page or reply to a thread. Mentioned people get a notification. Needs comment access."""
    return doc_comment_service.create_comment(db, user.id, page_id, payload)


@router.patch("/doc-comments/{comment_id}", response_model=DocCommentRead)
def update_comment(
    comment_id: UUID, payload: DocCommentUpdate, user: CurrentUser, db: Session = Depends(get_db)
) -> DocCommentRead:
    """Resolve, reopen or assign a thread, using the id of its first comment. Needs comment access."""
    return doc_comment_service.update_comment(db, user.id, comment_id, payload)


@router.get("/task-references", response_model=list[TaskReference])
def get_task_references(
    user: CurrentUser,
    ids: list[UUID] = Query(min_length=1, max_length=100),
    db: Session = Depends(get_db),
) -> list[TaskReference]:
    """Get the current title and status of up to 100 tasks. Tasks you cannot open are left out."""
    return doc_link_service.get_task_references(db, user.id, ids)


@router.get("/tasks/{task_id}/doc-pages", response_model=list[TaskDocPage])
def list_task_pages(
    task_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> list[TaskDocPage]:
    """List the pages that reference or are linked to a task, in active documents you can open."""
    return doc_link_service.list_task_pages(db, user.id, task_id)


@router.get("/page-references", response_model=list[PageReference])
def get_page_references(
    user: CurrentUser,
    ids: list[UUID] = Query(min_length=1, max_length=100),
    db: Session = Depends(get_db),
) -> list[PageReference]:
    """Get the current title and document of up to 100 pages. Pages you cannot open are left out."""
    return doc_link_service.get_page_references(db, user.id, ids)


@router.get("/page-search", response_model=list[PageReference])
def search_pages(
    user: CurrentUser,
    query: str = Query(default="", max_length=100),
    db: Session = Depends(get_db),
) -> list[PageReference]:
    """Find up to 20 pages by page or document title. Without `query`, get the latest edited ones."""
    return doc_link_service.search_pages(db, user.id, query)


# Live editing. See doc_live.py for the messages. It has its own path so that NGINX can treat it
# differently from normal requests.
@router.websocket("/live/doc-pages/{page_id}")
async def live_page(socket: WebSocket, page_id: UUID, format: int = 1) -> None:
    await doc_live.serve(socket, page_id, format)
