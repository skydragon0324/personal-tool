"""Converts pages to and from the shared (Yjs) documents used for live editing.

The layout is the one y-prosemirror uses in the browser: an XML fragment called "content", where
each block is an element, its settings are attributes, and formatted text is XML text. The title and
subtitle are shared texts.

pycrdt documents can only be used on the thread that made them. These functions make their own and
return bytes, so they can run on any thread.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from pycrdt import Doc, Text, XmlElement, XmlFragment, XmlText

from app.services.doc_content import MAX_DEPTH

CONTENT = "content"
TITLE = "title"
SUBTITLE = "subtitle"

# y-prosemirror adds a hash to a mark's name when the same mark can be used more than once.
_HASHED_MARK = re.compile(r"^(.*)--[a-zA-Z0-9+/=]{8}$", re.DOTALL)


@dataclass(frozen=True)
class PageState:
    title: str
    subtitle: str
    content: dict[str, Any]


def open_doc(state: bytes | None = None) -> Doc:
    doc: Doc = Doc()
    doc.get(CONTENT, type=XmlFragment)
    doc.get(TITLE, type=Text)
    doc.get(SUBTITLE, type=Text)
    if state:
        doc.apply_update(state)
    return doc


def _plain(value: Any) -> Any:
    """Yjs has one kind of number, so whole numbers arrive as 2.0."""
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, list):
        return [_plain(item) for item in value]
    if isinstance(value, dict):
        return {key: _plain(item) for key, item in value.items()}
    return value


# Reading


def _read_text(text: XmlText) -> list[dict[str, Any]]:
    nodes: list[dict[str, Any]] = []
    for part, formatting in text.diff():
        # Always in the same order, so a page only changes when someone edits it.
        if not isinstance(part, str) or not part:
            continue
        marks = []
        for name, attrs in sorted((formatting or {}).items()):
            if attrs is None:
                continue
            match = _HASHED_MARK.match(name)
            mark: dict[str, Any] = {"type": match.group(1) if match else name}
            if isinstance(attrs, dict) and attrs:
                mark["attrs"] = _plain(attrs)
            marks.append(mark)
        nodes.append({"type": "text", **({"marks": marks} if marks else {}), "text": part})
    return nodes


def _read_children(parent: XmlFragment | XmlElement, depth: int) -> list[dict[str, Any]]:
    # Deeper content is not allowed, and reading it could use up the stack.
    if depth > MAX_DEPTH:
        return []
    nodes: list[dict[str, Any]] = []
    for child in parent.children:
        if isinstance(child, XmlText):
            nodes.extend(_read_text(child))
        elif isinstance(child, XmlElement):
            attrs = {name: _plain(value) for name, value in child.attributes if value is not None}
            content = _read_children(child, depth + 1)
            nodes.append(
                {
                    "type": child.tag,
                    **({"attrs": attrs} if attrs else {}),
                    **({"content": content} if content else {}),
                }
            )
    return nodes


def _read(doc: Doc) -> PageState:
    content = _read_children(doc.get(CONTENT, type=XmlFragment), 1)
    return PageState(
        title=str(doc.get(TITLE, type=Text)),
        subtitle=str(doc.get(SUBTITLE, type=Text)),
        content={"type": "doc", **({"content": content} if content else {})},
    )


def read_state(state: bytes) -> PageState:
    return _read(open_doc(state))


# Writing


def _insert(parent: XmlFragment | XmlElement, index: int, nodes: list[dict[str, Any]]) -> None:
    position = index
    text: XmlText | None = None
    for node in nodes:
        if node["type"] == "text":
            # Like y-prosemirror, text with different formatting side by side shares one XML text.
            if text is None:
                text = parent.children.insert(position, XmlText())
                position += 1
            formatting = {
                mark["type"]: mark.get("attrs") or {} for mark in node.get("marks") or []
            }
            text.insert(len(text), node["text"], formatting or None)
            continue
        text = None
        element = parent.children.insert(position, XmlElement(node["type"]))
        position += 1
        for name, value in (node.get("attrs") or {}).items():
            if value is not None:
                element.attributes[name] = value
        _insert(element, 0, node.get("content") or [])


def _without_nulls(node: Any) -> Any:
    """For comparing. Shared documents do not store null settings or the order of formatting."""
    if isinstance(node, list):
        return [_without_nulls(item) for item in node]
    if isinstance(node, dict):
        return {
            key: sorted(cleaned, key=lambda mark: mark["type"]) if key == "marks" else cleaned
            for key, value in node.items()
            if (cleaned := _without_nulls(value)) is not None and cleaned not in ({}, [])
        }
    return node


def same_content(first: dict[str, Any] | None, second: dict[str, Any] | None) -> bool:
    empty = {"type": "doc"}
    return _without_nulls(first or empty) == _without_nulls(second or empty)


def _replace_content(doc: Doc, content: dict[str, Any] | None) -> None:
    """Change only the blocks that differ, so comments on the other blocks keep their place."""
    fragment = doc.get(CONTENT, type=XmlFragment)
    old = _without_nulls(_read_children(fragment, 1))
    new = (content or {}).get("content") or []
    target = _without_nulls(new)
    # Each element is one block. Anything else at this level is unexpected, so replace it all.
    comparable = len(old) == len(fragment.children)
    start = 0
    while comparable and start < min(len(old), len(target)) and old[start] == target[start]:
        start += 1
    end = 0
    while (
        comparable
        and end < min(len(old), len(target)) - start
        and old[-1 - end] == target[-1 - end]
    ):
        end += 1
    removed_to = len(fragment.children) - end
    if removed_to > start:
        del fragment.children[start:removed_to]
    _insert(fragment, start, new[start : len(new) - end])


def _replace_text(doc: Doc, name: str, value: str) -> None:
    text = doc.get(name, type=Text)
    if str(text) != value:
        text.clear()
        if value:
            text += value


def new_state(title: str, subtitle: str, content: dict[str, Any] | None) -> bytes:
    doc = open_doc()
    with doc.transaction():
        _insert(doc.get(CONTENT, type=XmlFragment), 0, (content or {}).get("content") or [])
        _replace_text(doc, TITLE, title)
        _replace_text(doc, SUBTITLE, subtitle)
    return doc.get_update()


def change_state(
    state: bytes, *, title: str, subtitle: str, content: dict[str, Any] | None
) -> bytes:
    """Make the shared document match these values. People editing it live get the change."""
    doc = open_doc(state)
    with doc.transaction():
        if not same_content(_read(doc).content, content):
            _replace_content(doc, content)
        _replace_text(doc, TITLE, title)
        _replace_text(doc, SUBTITLE, subtitle)
    return doc.get_update()


def merge_states(first: bytes, second: bytes) -> bytes:
    """Both documents' edits. The result is the same in either order, and nothing is lost."""
    doc = open_doc(first)
    doc.apply_update(second)
    return doc.get_update()
