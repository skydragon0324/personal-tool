from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, Query, Response, UploadFile, status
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
    DocPageCreate,
    DocPageMove,
    DocPageRead,
    DocPageUpdate,
    DocPeople,
    DocRead,
    DocRevisionRead,
    DocRevisionRestore,
    DocRevisionSummary,
    DocShareInput,
    DocSharingUpdate,
    DocUpdate,
    TaskDocPage,
    TaskReference,
)
from app.services import doc_comment_service, doc_page_service, doc_service

router = APIRouter(tags=["docs"])


@router.get("/docs", response_model=list[DocRead])
def list_docs(
    user: CurrentUser,
    show: Literal["active", "favorites", "archived"] = Query(default="active"),
    query: str | None = Query(default=None, max_length=100),
    db: Session = Depends(get_db),
) -> list[DocRead]:
    """List the documents you can open. `query` searches document titles, page titles and page text."""
    return doc_service.list_docs(db, user.id, show, query)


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
    return await doc_service.upload_image(db, user.id, doc_id, file)


@router.get("/doc-attachments/{attachment_id}/download")
def download_image(
    attachment_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> FileResponse:
    """Download an image. You must be able to open its document."""
    return doc_service.download_image(db, user.id, attachment_id)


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
    """Resolve or reopen a thread, using the id of its first comment. Needs comment access."""
    return doc_comment_service.update_comment(db, user.id, comment_id, payload)


@router.get("/task-references", response_model=list[TaskReference])
def get_task_references(
    user: CurrentUser,
    ids: list[UUID] = Query(min_length=1, max_length=100),
    db: Session = Depends(get_db),
) -> list[TaskReference]:
    """Get the current title and status of up to 100 tasks. Tasks you cannot open are left out."""
    return doc_service.get_task_references(db, user.id, ids)


@router.get("/tasks/{task_id}/doc-pages", response_model=list[TaskDocPage])
def list_task_pages(
    task_id: UUID, user: CurrentUser, db: Session = Depends(get_db)
) -> list[TaskDocPage]:
    """List the pages that reference a task, in active documents you can open."""
    return doc_service.list_task_pages(db, user.id, task_id)
