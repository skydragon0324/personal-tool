"""Images and files in documents: uploading, downloading, copying and moving them."""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from pathlib import Path

from fastapi import HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import Doc, DocAttachment, DocAttachmentDoc, DocPage, DocPageRevision
from app.schemas.doc import DocAttachmentRead
from app.services.doc_access import accessible_doc_ids, get_doc_for_user
from app.services.doc_content import attachment_ids, attachment_path
from app.services.storage import (
    IMAGE_CONTENT_TYPES,
    get_storage,
    read_upload_limited,
    safe_original_name,
)

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
COVER_PREFIX = "attachment:"


def cover_attachment_id(cover: str | None) -> uuid.UUID | None:
    if not cover or not cover.startswith(COVER_PREFIX):
        return None
    try:
        return uuid.UUID(cover.removeprefix(COVER_PREFIX))
    except ValueError:
        return None


def is_image_type(content_type: str) -> bool:
    return content_type in IMAGE_CONTENT_TYPES


def _used_in(doc_ids):
    """SQL condition: the file belongs to one of these documents, or is used in one of them."""
    return or_(
        DocAttachment.doc_id.in_(doc_ids),
        DocAttachment.id.in_(
            select(DocAttachmentDoc.attachment_id).where(DocAttachmentDoc.doc_id.in_(doc_ids))
        ),
    )


def find_attachment(db: Session, user_id: uuid.UUID, attachment_id: uuid.UUID) -> DocAttachment | None:
    return db.scalar(
        select(DocAttachment).where(
            DocAttachment.id == attachment_id, _used_in(accessible_doc_ids(user_id))
        )
    )


def is_in_doc(db: Session, doc_id: uuid.UUID, attachment_id: uuid.UUID) -> DocAttachment | None:
    return db.scalar(
        select(DocAttachment).where(DocAttachment.id == attachment_id, _used_in([doc_id]))
    )


def _read(attachment: DocAttachment) -> DocAttachmentRead:
    return DocAttachmentRead(
        id=attachment.id,
        original_name=attachment.original_name,
        content_type=attachment.content_type,
        size_bytes=attachment.size_bytes,
        download_url=f"{get_settings().public_base}{attachment_path(attachment.id)}",
    )


async def _upload(
    db: Session, doc: Doc, upload: UploadFile, name: str, content_type: str
) -> DocAttachmentRead:
    data = await read_upload_limited(upload, get_settings().max_upload_bytes)
    storage = get_storage()
    storage_key, _kind, size = storage.save(
        original_name=name, content_type=content_type, data=data
    )
    attachment = DocAttachment(
        doc_id=doc.id,
        original_name=name,
        storage_key=storage_key,
        content_type=content_type,
        size_bytes=size,
    )
    db.add(attachment)
    try:
        db.commit()
    except BaseException:
        db.rollback()
        storage.delete(storage_key)
        raise
    return _read(attachment)


def _content_type(upload: UploadFile, default: str) -> str:
    return (upload.content_type or default).split(";")[0].strip().lower()


async def upload_image(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, upload: UploadFile
) -> DocAttachmentRead:
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True)
    name = safe_original_name(upload.filename or "image")
    content_type = _content_type(upload, "")
    if not is_image_type(content_type) or Path(name).suffix.lower() not in IMAGE_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only images can be added to a document",
        )
    return await _upload(db, doc, upload, name, content_type)


async def upload_file(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, upload: UploadFile
) -> DocAttachmentRead:
    """Any kind of file that tasks also accept."""
    doc, _role = get_doc_for_user(db, user_id, doc_id, edit=True)
    name = safe_original_name(upload.filename or "file")
    return await _upload(db, doc, upload, name, _content_type(upload, "application/octet-stream"))


def download(db: Session, user_id: uuid.UUID, attachment_id: uuid.UUID) -> FileResponse:
    attachment = find_attachment(db, user_id, attachment_id)
    if attachment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")
    # FileResponse tells browsers to download it, so an uploaded file never runs as a page.
    return FileResponse(
        path=get_storage().open(attachment.storage_key),
        media_type=attachment.content_type,
        filename=attachment.original_name,
    )


def _page_files(page: DocPage) -> set[uuid.UUID]:
    cover = cover_attachment_id(page.cover)
    return attachment_ids(page.content) | ({cover} if cover else set())


def copy_files(
    db: Session,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    pages: Iterable[DocPage],
    new_keys: list[str],
) -> dict[uuid.UUID, uuid.UUID]:
    """Copy the files these pages use. Adds their storage keys to `new_keys` as it goes."""
    used: set[uuid.UUID] = set()
    for page in pages:
        used |= _page_files(page)
    storage = get_storage()
    copies: dict[uuid.UUID, uuid.UUID] = {}
    for attachment in db.scalars(
        select(DocAttachment).where(DocAttachment.id.in_(used), _used_in([source_id]))
    ).all():
        key, _kind, size = storage.save(
            original_name=attachment.original_name,
            content_type=attachment.content_type,
            data=storage.open(attachment.storage_key).read_bytes(),
        )
        new_keys.append(key)
        copied = DocAttachment(
            id=uuid.uuid4(),
            doc_id=target_id,
            original_name=attachment.original_name,
            storage_key=key,
            content_type=attachment.content_type,
            size_bytes=size,
        )
        db.add(copied)
        copies[attachment.id] = copied.id
    return copies


def share_files_with(
    db: Session, source_id: uuid.UUID, target_id: uuid.UUID, pages: list[DocPage]
) -> None:
    """Let readers of the target document open the files used by pages that are moving there.

    Includes files in the pages' history. The links in the content stay the same, so people editing
    the pages live are not interrupted.
    """
    used: set[uuid.UUID] = set()
    for page in pages:
        used |= _page_files(page)
    for content in db.scalars(
        select(DocPageRevision.content).where(
            DocPageRevision.page_id.in_([page.id for page in pages])
        )
    ).all():
        used |= attachment_ids(content)
    for attachment_id in db.scalars(
        select(DocAttachment.id).where(DocAttachment.id.in_(used), _used_in([source_id]))
    ).all():
        db.execute(
            insert(DocAttachmentDoc)
            .values(attachment_id=attachment_id, doc_id=target_id)
            .on_conflict_do_nothing()
        )


def keep_files_used_elsewhere(db: Session, board_id: uuid.UUID) -> None:
    """Before a board is deleted, give files used by other boards' documents to those documents."""
    doomed = select(Doc.id).where(Doc.board_id == board_id)
    rows = db.execute(
        select(DocAttachment, DocAttachmentDoc.doc_id)
        .join(DocAttachmentDoc, DocAttachmentDoc.attachment_id == DocAttachment.id)
        .where(DocAttachment.doc_id.in_(doomed), DocAttachmentDoc.doc_id.not_in(doomed))
    ).all()
    for attachment, doc_id in rows:
        attachment.doc_id = doc_id
    db.flush()
