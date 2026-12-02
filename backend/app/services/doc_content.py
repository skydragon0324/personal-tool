"""Checks, cleans and reads the rich text (Tiptap JSON) of document pages.

Only the content the editor can make is accepted, so a page can never hold embeds, images from
other sites or unsafe links, whatever a client sends. Content sent in a request is refused if it is
not valid (`validate_doc_content`). Live edits cannot be refused once other people have them, so
what is saved from them is cleaned instead (`clean_doc_content`).
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Callable, Iterator
from typing import Any
from urllib.parse import urlparse

from fastapi import HTTPException, status

MAX_CONTENT_BYTES = 2_000_000
MAX_DEPTH = 100
MAX_COLUMNS = 8

# Raise this when a node, mark or setting is added, here and in the frontend (`doc-schema.ts`). An
# editor that does not know one deletes it, so editors with another version are refused.
FORMAT_VERSION = 3

# What the first version of Docs could show.
_NODE_TYPES_1 = {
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
NODE_TYPES = _NODE_TYPES_1 | {
    "columnLayout",
    "column",
    "toggle",
    "banner",
    "pullQuote",
    "docButton",
    "tableOfContents",
    "fileAttachment",
    "pageReference",
    "syncedBlock",
}
_MARK_TYPES_1 = {"bold", "italic", "strike", "underline", "code", "link", "textStyle", "highlight"}
MARK_TYPES = _MARK_TYPES_1 | {"badge"}
TEXT_BLOCKS = {"paragraph", "heading", "codeBlock", "pullQuote"}
# For sections and headings. The same list is in the frontend (`icons.ts`).
BLOCK_ICONS = {
    "info",
    "tip",
    "warning",
    "success",
    "target",
    "checklist",
    "flag",
    "calendar",
    "people",
    "star",
}
# Nodes that only refer to something else by its id.
REFERENCE_IDS = {
    "taskReference": "taskId",
    "pageReference": "pageId",
    "syncedBlock": "syncedId",
    "fileAttachment": "attachmentId",
}
# No scheme is a link inside the app or to the same site.
LINK_SCHEMES = {"", "http", "https", "mailto", "tel"}

_IMAGE_SRC = re.compile(r"(?:https?://[^/]+)?/api/v1/doc-attachments/([0-9a-fA-F-]{36})/download")
# Browsers ignore these inside a scheme, so "java\nscript:" would still run.
_IGNORED_IN_URL = re.compile(r"[\x00-\x20\x7f]")
# Colours go into style attributes, so nothing that could add to the style is allowed.
_COLOR = re.compile(r"(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,30}|rgba?\([0-9., %]{1,40}\))")
_COLOR_ATTRS = {"color", "background", "backgroundColor"}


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


def _uuid(value: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _valid_attrs(attrs: dict[str, Any]) -> bool:
    for name, value in attrs.items():
        # Table cells store their column widths as a list of numbers.
        values = value if isinstance(value, list) else [value]
        if any(isinstance(item, (dict, list)) for item in values):
            return False
        if name in _COLOR_ATTRS and value is not None:
            if not isinstance(value, str) or not _COLOR.fullmatch(value):
                return False
        if name == "icon" and value is not None:
            if not isinstance(value, str) or value not in BLOCK_ICONS:
                return False
    return True


def is_safe_link(href: Any) -> bool:
    if not isinstance(href, str):
        return False
    try:
        return urlparse(_IGNORED_IN_URL.sub("", href)).scheme.lower() in LINK_SCHEMES
    except ValueError:
        return False


def _check_attrs(attrs: Any) -> dict[str, Any]:
    if attrs is None:
        return {}
    if not isinstance(attrs, dict) or not _valid_attrs(attrs):
        raise _invalid()
    return attrs


def _check_link(href: Any) -> None:
    if not isinstance(href, str):
        raise _invalid()
    try:
        urlparse(_IGNORED_IN_URL.sub("", href))
    except ValueError as exc:
        raise _invalid() from exc
    if not is_safe_link(href):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Unsafe URL")


def content_bytes(content: dict[str, Any] | None) -> int:
    return len(json.dumps(content, ensure_ascii=False).encode("utf-8", "replace"))


def validate_doc_content(content: dict[str, Any] | None, *, synced: bool = False) -> None:
    """Refuse content that is not valid. `synced` is for the content of a synced block."""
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
        # A synced block inside another could contain itself.
        if synced and kind == "syncedBlock":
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
        if kind in REFERENCE_IDS and _uuid(attrs.get(REFERENCE_IDS[kind])) is None:
            raise _invalid()
        if kind == "docButton" and attrs.get("href"):
            _check_link(attrs["href"])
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
        if kind == "columnLayout" and len(children) > MAX_COLUMNS:
            raise _invalid()
        stack.extend((child, depth + 1) for child in children)
    # After the depth check, because json.dumps is recursive.
    if content_bytes(content) > MAX_CONTENT_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="The page is too large"
        )


def _clean_marks(marks: Any) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for mark in marks if isinstance(marks, list) else []:
        if not isinstance(mark, dict) or mark.get("type") not in MARK_TYPES:
            continue
        attrs = mark.get("attrs") or {}
        if not isinstance(attrs, dict) or not _valid_attrs(attrs):
            continue
        if mark["type"] == "link" and not is_safe_link(attrs.get("href")):
            continue
        cleaned.append({"type": mark["type"], **({"attrs": attrs} if attrs else {})})
    return cleaned


def _clean_node(node: Any, depth: int, synced: bool) -> dict[str, Any] | None:
    if not isinstance(node, dict) or depth > MAX_DEPTH:
        return None
    kind = node.get("type")
    if not isinstance(kind, str) or kind not in NODE_TYPES or (kind == "doc") != (depth == 0):
        return None
    if synced and kind == "syncedBlock":
        return None
    if kind == "text":
        text = node.get("text")
        if not isinstance(text, str) or not text:
            return None
        marks = _clean_marks(node.get("marks"))
        return {"type": "text", **({"marks": marks} if marks else {}), "text": text}
    attrs = node.get("attrs") or {}
    if not isinstance(attrs, dict):
        attrs = {}
    attrs = {name: value for name, value in attrs.items() if _valid_attrs({name: value})}
    if kind == "image" and not (
        isinstance(attrs.get("src"), str) and _IMAGE_SRC.fullmatch(attrs["src"])
    ):
        return None
    if kind in REFERENCE_IDS and _uuid(attrs.get(REFERENCE_IDS[kind])) is None:
        return None
    if kind == "docButton" and attrs.get("href") and not is_safe_link(attrs["href"]):
        attrs["href"] = ""
    children = [
        cleaned
        for child in node.get("content") or []
        if (cleaned := _clean_node(child, depth + 1, synced)) is not None
    ]
    marks = _clean_marks(node.get("marks"))
    return {
        "type": kind,
        **({"attrs": attrs} if attrs else {}),
        **({"content": children} if children else {}),
        **({"marks": marks} if marks else {}),
    }


def clean_doc_content(content: dict[str, Any], *, synced: bool = False) -> dict[str, Any]:
    """The content without anything that is not allowed. The rest is kept as it is."""
    return _clean_node(content, 0, synced) or {"type": "doc"}


def needs_format(content: dict[str, Any] | None) -> int:
    """The oldest editor version that can show this content without losing any of it."""
    needed = 1
    for node in _nodes(content):
        attrs = node.get("attrs") or {}
        if attrs.get("icon"):
            return 3
        if _needs_format_2(node, attrs):
            needed = 2
    return needed


def _needs_format_2(node: dict[str, Any], attrs: dict[str, Any]) -> bool:
    if node["type"] not in _NODE_TYPES_1:
        return True
    if any(mark["type"] not in _MARK_TYPES_1 for mark in node.get("marks") or []):
        return True
    # Also things the first version knew, but with settings it would drop.
    if node["type"] == "heading" and (attrs.get("level") == 4 or attrs.get("collapsed")):
        return True
    settings = ("indent", "backgroundColor", "verticalAlign", "cellAlign")
    return any(attrs.get(name) for name in settings)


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
        elif kind in ("docButton", "fileAttachment"):
            attrs = node.get("attrs") or {}
            lines.append(str(attrs.get("label") or attrs.get("name") or ""))
    return "\n".join(line.strip() for line in lines if line.strip())


def referenced_ids(content: dict[str, Any] | None, kind: str) -> set[uuid.UUID]:
    """The ids that the nodes of this kind (see `REFERENCE_IDS`) refer to."""
    return {
        found
        for node in _nodes(content)
        if node.get("type") == kind
        and (found := _uuid((node.get("attrs") or {}).get(REFERENCE_IDS[kind])))
    }


def referenced_task_ids(content: dict[str, Any] | None) -> set[uuid.UUID]:
    return referenced_ids(content, "taskReference")


def _image_id(node: dict[str, Any]) -> uuid.UUID | None:
    match = _IMAGE_SRC.fullmatch(str((node.get("attrs") or {}).get("src")))
    return _uuid(match.group(1)) if match else None


def attachment_ids(content: dict[str, Any] | None) -> set[uuid.UUID]:
    """The images and files used in the content."""
    images = {
        found for node in _nodes(content) if node.get("type") == "image" and (found := _image_id(node))
    }
    return images | referenced_ids(content, "fileAttachment")


def attachment_path(attachment_id: uuid.UUID) -> str:
    return f"/api/v1/doc-attachments/{attachment_id}/download"


def image_attachment_id(node: dict[str, Any]) -> uuid.UUID | None:
    return _image_id(node)


def with_copied_attachments(
    content: dict[str, Any] | None, copies: dict[uuid.UUID, uuid.UUID]
) -> dict[str, Any] | None:
    """A copy of the content that uses the copied images and files."""
    if content is None:
        return None
    copied = json.loads(json.dumps(content))
    for node in _nodes(copied):
        if node.get("type") == "image":
            old = _image_id(node)
            if old in copies:
                node["attrs"]["src"] = attachment_path(copies[old])
        elif node.get("type") == "fileAttachment":
            old = _uuid(node["attrs"].get("attachmentId"))
            if old in copies:
                node["attrs"]["attachmentId"] = str(copies[old])
    return copied


def map_nodes(
    content: dict[str, Any], change: Callable[[dict[str, Any]], list[dict[str, Any]] | None]
) -> dict[str, Any]:
    """A copy of the content. `change` can replace a node by returning a list, or keep it with None."""
    children: list[dict[str, Any]] = []
    for child in content.get("content") or []:
        replaced = change(child)
        children.extend([map_nodes(child, change)] if replaced is None else replaced)
    return {**content, **({"content": children} if children else {})}
