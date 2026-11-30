"""Checks and reads the rich text (Tiptap JSON) of document pages.

Only the content the editor can make is accepted, so a page can never hold embeds, images from
other sites or unsafe links, whatever a client sends.
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Iterator
from typing import Any
from urllib.parse import urlparse

from fastapi import HTTPException, status

MAX_CONTENT_BYTES = 2_000_000
MAX_DEPTH = 100

NODE_TYPES = {
    "doc",
    "paragraph",
    "text",
    "heading",
    "bulletList",
    "orderedList",
    "listItem",
    "taskList",
    "taskItem",
    "blockquote",
    "codeBlock",
    "horizontalRule",
    "hardBreak",
    "image",
    "table",
    "tableRow",
    "tableHeader",
    "tableCell",
    "taskReference",
}
MARK_TYPES = {"bold", "italic", "strike", "underline", "code", "link", "textStyle", "highlight"}
TEXT_BLOCKS = {"paragraph", "heading", "codeBlock"}
# No scheme is a link inside the app or to the same site.
LINK_SCHEMES = {"", "http", "https", "mailto", "tel"}

_IMAGE_SRC = re.compile(r"(?:https?://[^/]+)?/api/v1/doc-attachments/([0-9a-fA-F-]{36})/download")
# Browsers ignore these inside a scheme, so "java\nscript:" would still run.
_IGNORED_IN_URL = re.compile(r"[\x00-\x20\x7f]")


def _invalid() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="The page content is not valid"
    )


def _nodes(content: dict[str, Any] | None) -> Iterator[dict[str, Any]]:
    """Every node of checked content, in reading order."""
    stack = [content] if content else []
    while stack:
        node = stack.pop()
        yield node
        stack.extend(reversed(node.get("content") or []))


def _check_attrs(attrs: Any) -> dict[str, Any]:
    if attrs is None:
        return {}
    if not isinstance(attrs, dict):
        raise _invalid()
    for value in attrs.values():
        # Table cells store their column widths as a list of numbers.
        values = value if isinstance(value, list) else [value]
        if any(isinstance(item, (dict, list)) for item in values):
            raise _invalid()
    return attrs


def _check_link(href: Any) -> None:
    if not isinstance(href, str):
        raise _invalid()
    try:
        scheme = urlparse(_IGNORED_IN_URL.sub("", href)).scheme.lower()
    except ValueError as exc:
        raise _invalid() from exc
    if scheme not in LINK_SCHEMES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Unsafe URL")


def validate_doc_content(content: dict[str, Any] | None) -> None:
    if content is None:
        return
    if content.get("type") != "doc":
        raise _invalid()
    stack: list[tuple[Any, int]] = [(content, 0)]
    while stack:
        node, depth = stack.pop()
        if not isinstance(node, dict) or depth > MAX_DEPTH:
            raise _invalid()
        kind = node.get("type")
        if not isinstance(kind, str) or kind not in NODE_TYPES or (kind == "doc") != (depth == 0):
            raise _invalid()
        attrs = _check_attrs(node.get("attrs"))
        if kind == "text" and not isinstance(node.get("text"), str):
            raise _invalid()
        if kind == "image":
            src = attrs.get("src")
            if not isinstance(src, str) or not _IMAGE_SRC.fullmatch(src):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Images must be uploaded to the document",
                )
        if kind == "taskReference" and _uuid(attrs.get("taskId")) is None:
            raise _invalid()
        marks = node.get("marks") or []
        if not isinstance(marks, list):
            raise _invalid()
        for mark in marks:
            if not isinstance(mark, dict):
                raise _invalid()
            mark_type = mark.get("type")
            if not isinstance(mark_type, str) or mark_type not in MARK_TYPES:
                raise _invalid()
            mark_attrs = _check_attrs(mark.get("attrs"))
            if mark_type == "link":
                _check_link(mark_attrs.get("href"))
        children = node.get("content") or []
        if not isinstance(children, list):
            raise _invalid()
        stack.extend((child, depth + 1) for child in children)
    # After the depth check, because json.dumps is recursive.
    if len(json.dumps(content, ensure_ascii=False).encode("utf-8", "replace")) > MAX_CONTENT_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="The page is too large"
        )


def _uuid(value: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(value) if isinstance(value, str) else None
    except ValueError:
        return None


def doc_text(content: dict[str, Any] | None) -> str:
    """The text to search: one line per block, with formatting inside a word ignored."""
    lines: list[str] = []
    for node in _nodes(content):
        kind = node.get("type")
        if kind in TEXT_BLOCKS:
            lines.append("")
        elif kind == "text":
            if not lines:
                lines.append("")
            lines[-1] += node["text"]
        elif kind == "hardBreak":
            lines.append("")
    return "\n".join(line.strip() for line in lines if line.strip())


def referenced_task_ids(content: dict[str, Any] | None) -> set[uuid.UUID]:
    return {
        task_id
        for node in _nodes(content)
        if node.get("type") == "taskReference"
        and (task_id := _uuid((node.get("attrs") or {}).get("taskId")))
    }


def image_attachment_ids(content: dict[str, Any] | None) -> set[uuid.UUID]:
    found: set[uuid.UUID] = set()
    for node in _nodes(content):
        if node.get("type") == "image":
            match = _IMAGE_SRC.fullmatch(str((node.get("attrs") or {}).get("src")))
            attachment_id = _uuid(match.group(1)) if match else None
            if attachment_id:
                found.add(attachment_id)
    return found


def attachment_path(attachment_id: uuid.UUID) -> str:
    return f"/api/v1/doc-attachments/{attachment_id}/download"


def with_copied_images(
    content: dict[str, Any] | None, copies: dict[uuid.UUID, uuid.UUID]
) -> dict[str, Any] | None:
    """A copy of the content whose images point at their copied files."""
    if content is None:
        return None
    copied = json.loads(json.dumps(content))
    for node in _nodes(copied):
        if node.get("type") == "image":
            match = _IMAGE_SRC.fullmatch(str((node.get("attrs") or {}).get("src")))
            new_id = copies.get(uuid.UUID(match.group(1))) if match and _uuid(match.group(1)) else None
            if new_id:
                node["attrs"]["src"] = attachment_path(new_id)
    return copied
