"""Exports a page, or a whole document, as HTML or Markdown.

Everything in an export is something the user can open: tasks, pages and synced blocks they cannot
open are left out or shown as unavailable. The app makes PDFs by printing the HTML version.
"""

from __future__ import annotations

import base64
import re
import uuid
from dataclasses import dataclass, field
from html import escape
from typing import Any, Literal
from urllib.parse import quote

from fastapi import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import Doc, DocAttachment, DocPage
from app.services.doc_access import accessible_doc_ids, get_doc_for_user, get_page_for_user
from app.services.doc_content import (
    BLOCK_ICONS,
    attachment_ids,
    attachment_path,
    image_attachment_id,
    is_safe_link,
    map_nodes,
    referenced_ids,
)
from app.services.doc_file_service import cover_attachment_id, find_attachment
from app.services.doc_link_service import get_page_references, get_task_references
from app.services.storage import get_storage

ExportFormat = Literal["html", "markdown"]
UNAVAILABLE = "Not available"
FONTS = {
    "sans": "system-ui, 'Segoe UI', sans-serif",
    "serif": "Georgia, 'Times New Roman', serif",
    "mono": "ui-monospace, Consolas, monospace",
}
SIZES = {"small": "14px", "normal": "16px", "large": "19px"}


@dataclass
class Context:
    """What the pages refer to, limited to what the user can open."""

    tasks: dict[str, str] = field(default_factory=dict)
    pages: dict[str, tuple[str, str]] = field(default_factory=dict)
    synced: dict[str, dict[str, Any]] = field(default_factory=dict)
    files: dict[uuid.UUID, DocAttachment] = field(default_factory=dict)
    # Images are put inside HTML exports, so the file also works on its own.
    embed_images: bool = False

    def file_url(self, attachment_id: uuid.UUID | None) -> str:
        if attachment_id is None:
            return ""
        return f"{get_settings().public_base}{attachment_path(attachment_id)}"

    def image_source(self, attachment_id: uuid.UUID | None) -> str | None:
        attachment = self.files.get(attachment_id) if attachment_id else None
        if attachment is None:
            return None
        if not self.embed_images:
            return self.file_url(attachment.id)
        try:
            data = get_storage().open(attachment.storage_key).read_bytes()
        except Exception:
            # The file is missing. Export the rest of the page anyway.
            return None
        return f"data:{attachment.content_type};base64,{base64.b64encode(data).decode()}"


def _load_context(db: Session, user_id: uuid.UUID, pages: list[DocPage]) -> Context:
    context = Context()
    contents = [page.content for page in pages]
    synced_ids = set().union(*(referenced_ids(item, "syncedBlock") for item in contents))
    for block in db.scalars(
        select(DocPage).where(
            DocPage.id.in_(synced_ids),
            DocPage.kind == "synced",
            DocPage.doc_id.in_(accessible_doc_ids(user_id)),
        )
    ).all():
        context.synced[str(block.id)] = block.content or {"type": "doc"}
    contents.extend(context.synced.values())

    task_ids = set().union(*(referenced_ids(item, "taskReference") for item in contents))
    for task in get_task_references(db, user_id, list(task_ids)):
        context.tasks[str(task.id)] = f"{task.title} ({task.status_name})"
    page_ids = set().union(*(referenced_ids(item, "pageReference") for item in contents))
    for page in get_page_references(db, user_id, list(page_ids)):
        context.pages[str(page.id)] = (page.title, f"/docs/{page.doc_id}/pages/{page.id}")
    file_ids = set().union(*(attachment_ids(item) for item in contents))
    file_ids |= {found for page in pages if (found := cover_attachment_id(page.cover))}
    for file_id in file_ids:
        attachment = find_attachment(db, user_id, file_id)
        if attachment is not None:
            context.files[file_id] = attachment
    return context


def _with_synced(content: dict[str, Any] | None, context: Context) -> dict[str, Any]:
    """The content with each synced block replaced by what it shows."""

    def change(node: dict[str, Any]) -> list[dict[str, Any]] | None:
        if node.get("type") != "syncedBlock":
            return None
        block = context.synced.get(str((node.get("attrs") or {}).get("syncedId")))
        if block is None:
            return [{"type": "paragraph", "content": [{"type": "text", "text": UNAVAILABLE}]}]
        return list(block.get("content") or [])

    return map_nodes(content or {"type": "doc"}, change)


def _headings(content: dict[str, Any]) -> list[tuple[int, str]]:
    found: list[tuple[int, str]] = []

    def visit(node: dict[str, Any]) -> None:
        if node.get("type") == "heading":
            text = "".join(child.get("text", "") for child in node.get("content") or [])
            if text.strip():
                found.append((int((node.get("attrs") or {}).get("level") or 1), text.strip()))
        for child in node.get("content") or []:
            visit(child)

    visit(content)
    return found


# HTML

_SIMPLE = {
    "bulletList": "ul",
    "listItem": "li",
    "tableRow": "tr",
}
_MARKS = {"bold": "strong", "italic": "em", "strike": "s", "underline": "u", "code": "code"}


def _style(**rules: Any) -> str:
    """A style attribute. Values were checked when saved, and are escaped here as well."""
    text = ";".join(
        f"{name.replace('_', '-')}:{value}" for name, value in rules.items() if value not in (None, "")
    )
    return f' style="{escape(text, quote=True)}"' if text else ""


# Shown by the styles, so they do not become part of the text when the file is imported again.
_ICON_SYMBOLS = {
    "info": "\u2139\ufe0f",
    "tip": "\U0001f4a1",
    "warning": "\u26a0\ufe0f",
    "success": "\u2705",
    "target": "\U0001f3af",
    "checklist": "\U0001f4cb",
    "flag": "\U0001f6a9",
    "calendar": "\U0001f4c5",
    "people": "\U0001f465",
    "star": "\u2b50",
}


def _icon_attribute(attrs: dict[str, Any]) -> str:
    return f' data-icon="{attrs["icon"]}"' if attrs.get("icon") in BLOCK_ICONS else ""


def _safe_css(value: Any) -> str | None:
    return value if isinstance(value, str) and re.fullmatch(r"[\w #(),.%'-]{1,60}", value) else None


def _html_text(node: dict[str, Any]) -> str:
    html = escape(node.get("text", ""))
    for mark in node.get("marks") or []:
        attrs = mark.get("attrs") or {}
        kind = mark["type"]
        if kind in _MARKS:
            html = f"<{_MARKS[kind]}>{html}</{_MARKS[kind]}>"
        elif kind == "link" and is_safe_link(attrs.get("href")):
            html = f'<a href="{escape(attrs["href"], quote=True)}">{html}</a>'
        elif kind == "highlight":
            html = f"<mark{_style(background=_safe_css(attrs.get('color')))}>{html}</mark>"
        elif kind == "badge":
            color = _safe_css(attrs.get("color")) or "gray"
            html = f'<span class="badge"{_style(border_color=color)}>{html}</span>'
        elif kind == "textStyle":
            size = _safe_css(str(attrs.get("fontSize") or ""))
            html = (
                f"<span{_style(color=_safe_css(attrs.get('color')), font_family=_safe_css(attrs.get('fontFamily')), font_size=f'{size}px' if size else None)}>"
                f"{html}</span>"
            )
    return html


def _html_children(node: dict[str, Any], context: Context, toc: str) -> str:
    return "".join(_html(child, context, toc) for child in node.get("content") or [])


def _html(node: dict[str, Any], context: Context, toc: str) -> str:
    kind = node.get("type")
    attrs = node.get("attrs") or {}
    if kind == "text":
        return _html_text(node)
    if kind == "hardBreak":
        return "<br>"
    if kind == "horizontalRule":
        return "<hr>"
    if kind == "tableOfContents":
        return toc
    if kind == "image":
        source = context.image_source(image_attachment_id(node))
        alt = escape(str(attrs.get("alt") or ""), quote=True)
        return f'<p><img src="{source}" alt="{alt}"></p>' if source else f"<p>[{alt or UNAVAILABLE}]</p>"
    if kind == "taskReference":
        return f'<span class="ref">{escape(context.tasks.get(str(attrs.get("taskId")), UNAVAILABLE))}</span>'
    if kind == "pageReference":
        title, _path = context.pages.get(str(attrs.get("pageId")), (UNAVAILABLE, ""))
        return f'<span class="ref">{escape(title)}</span>'
    if kind == "fileAttachment":
        attachment_id = uuid.UUID(str(attrs["attachmentId"]))
        if attachment_id not in context.files:
            return f"<p>{UNAVAILABLE}</p>"
        name = escape(context.files[attachment_id].original_name)
        return f'<p><a href="{context.file_url(attachment_id)}">{name}</a></p>'
    if kind == "docButton":
        label = escape(str(attrs.get("label") or ""))
        href = attrs.get("href")
        if not href or not is_safe_link(href):
            return f'<p><span class="button">{label}</span></p>'
        return f'<p><a class="button" href="{escape(href, quote=True)}">{label}</a></p>'

    inner = _html_children(node, context, toc)
    indent = attrs.get("indent")
    block = _style(
        text_align=_safe_css(attrs.get("textAlign")),
        margin_left=f"{min(int(indent), 8) * 1.5}rem" if isinstance(indent, int) and indent else None,
    )
    if kind in _SIMPLE:
        return f"<{_SIMPLE[kind]}>{inner}</{_SIMPLE[kind]}>"
    if kind == "paragraph":
        return f"<p{block}>{inner or '<br>'}</p>"
    if kind == "heading":
        level = min(max(int(attrs.get("level") or 1), 1), 4)
        # The page's title is the <h1>.
        return f"<h{level + 1}{_icon_attribute(attrs)}{block}>{inner}</h{level + 1}>"
    if kind == "orderedList":
        start = attrs.get("start")
        return f"<ol{f' start={start}' if isinstance(start, int) and start != 1 else ''}>{inner}</ol>"
    if kind == "taskList":
        return f'<ul class="checklist">{inner}</ul>'
    if kind == "taskItem":
        checked = " checked" if attrs.get("checked") else ""
        return f'<li><input type="checkbox" disabled{checked}><div>{inner}</div></li>'
    if kind == "blockquote":
        return f"<blockquote>{inner}</blockquote>"
    if kind == "pullQuote":
        return f'<blockquote class="pull">{inner}</blockquote>'
    if kind == "banner":
        color = _safe_css(attrs.get("color"))
        marked = f' data-color="{color}"' if color else ""
        return (
            f'<div class="banner" data-banner{marked}{_icon_attribute(attrs)}'
            f"{_style(border_color=color)}>{inner}</div>"
        )
    if kind == "codeBlock":
        return f"<pre><code>{inner}</code></pre>"
    if kind == "toggle":
        children = node.get("content") or []
        first = _html(children[0], context, toc) if children else ""
        rest = "".join(_html(child, context, toc) for child in children[1:])
        # Open, so nothing is hidden when it is printed.
        return f"<details open><summary>{first}</summary>{rest}</details>"
    if kind == "columnLayout":
        align = {"center": "center", "bottom": "end"}.get(str(attrs.get("align")), "start")
        return f'<div class="columns"{_style(align_items=align)}>{inner}</div>'
    if kind == "column":
        width = attrs.get("width")
        grow = width if isinstance(width, (int, float)) and 0 < width < 1000 else 1
        return (
            f"<div{_style(flex=f'{grow} 1 0', background=_safe_css(attrs.get('background')))}>"
            f"{inner}</div>"
        )
    if kind == "table":
        return f"<table><tbody>{inner}</tbody></table>"
    if kind in ("tableHeader", "tableCell"):
        tag = "th" if kind == "tableHeader" else "td"
        spans = "".join(
            f' {name}="{attrs[name]}"'
            for name in ("colspan", "rowspan")
            if isinstance(attrs.get(name), int) and attrs[name] > 1
        )
        widths = attrs.get("colwidth")
        width = (
            f"{sum(int(item) for item in widths)}px"
            if isinstance(widths, list) and widths and all(isinstance(i, (int, float)) for i in widths)
            else None
        )
        look = _style(
            background=_safe_css(attrs.get("backgroundColor")),
            vertical_align=_safe_css(attrs.get("verticalAlign")),
            text_align=_safe_css(attrs.get("cellAlign")),
            width=width,
        )
        return f"<{tag}{spans}{look}>{inner}</{tag}>"
    return inner


_CSS = """
*{box-sizing:border-box}body{margin:2rem auto;padding:0 1.5rem;max-width:52rem;color:#1c2b28;line-height:1.6}
article{break-after:page}article:last-child{break-after:auto}article.full{max-width:none}
h1{margin-bottom:.25rem}.subtitle,.ref{color:#51615d}.cover{height:10rem;width:100%;object-fit:cover}
img{max-width:100%}table{border-collapse:collapse;width:100%;table-layout:fixed}
th,td{border:1px solid #cdd8d5;padding:.4rem .6rem;vertical-align:top;text-align:left;overflow-wrap:anywhere}
th{background:#eef4f2}.columns{display:flex;gap:1.5rem}.columns>div{min-width:0;padding:.25rem}
blockquote{margin-left:0;padding-left:1rem;border-left:3px solid #9db5af}
.pull{border:0;font-size:1.35em;text-align:center}.banner{border:1px solid #cdd8d5;padding:.5rem 1rem;border-radius:8px}
pre{background:#f3f6f5;padding:1rem;white-space:pre-wrap}.badge{border:1px solid;border-radius:99px;padding:0 .5em;font-size:.85em}
.button{display:inline-block;border:1px solid;border-radius:99px;padding:.35rem 1rem;text-decoration:none}
.checklist{list-style:none;padding:0}.checklist li{display:flex;gap:.5rem}.checklist p{margin:0}
@media print{body{margin:0;max-width:none;print-color-adjust:exact;-webkit-print-color-adjust:exact}tr,img,.banner{break-inside:avoid}h1,h2,h3,h4,h5{break-after:avoid}}
""" + "".join(
    f'[data-icon="{name}"]::before{{content:"{symbol} "}}\n' for name, symbol in _ICON_SYMBOLS.items()
)


def _page_html(page: DocPage, context: Context) -> str:
    content = _with_synced(page.content, context)
    toc = "".join(
        f'<li style="margin-left:{(level - 1) * 1.2}rem">{escape(text)}</li>'
        for level, text in _headings(content)
    )
    toc = f"<ul>{toc}</ul>" if toc else ""
    style = page.style or {}
    look = _style(
        font_family=FONTS.get(str(style.get("font"))), font_size=SIZES.get(str(style.get("size")))
    )
    cover = context.image_source(cover_attachment_id(page.cover))
    icon = f"{escape(page.icon)} " if page.icon else ""
    subtitle = f'<p class="subtitle">{escape(page.subtitle)}</p>' if page.subtitle else ""
    return (
        f"<article{' class=full' if style.get('width') == 'full' else ''}{look}>"
        f"{f'<img class=cover src={chr(34)}{cover}{chr(34)} alt={chr(34)}{chr(34)}>' if cover else ''}"
        f"<h1>{icon}{escape(page.title)}</h1>{subtitle}"
        f"{_html_children(content, context, toc)}</article>"
    )


def _to_html(title: str, pages: list[DocPage], context: Context) -> str:
    context.embed_images = True
    body = "\n".join(_page_html(page, context) for page in pages)
    # Nothing in an export can run or load anything, even if a check above is ever wrong.
    policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'"
    return (
        '<!doctype html>\n<html><head><meta charset="utf-8">'
        f'<meta http-equiv="Content-Security-Policy" content="{policy}">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{escape(title)}</title><style>{_CSS}</style></head>\n<body>\n{body}\n</body></html>\n"
    )


# Markdown

_MD_SPECIAL = re.compile(r"([\\`*_\[\]<>|~])")


def _md_escape(text: str) -> str:
    escaped = _MD_SPECIAL.sub(r"\\\1", text)
    # Also what would start a heading, list or quote at the beginning of a line.
    return re.sub(r"^(\s*)([#+-]|\d+(?=[.)]))", r"\1\\\2", escaped)


def _md_inline(node: dict[str, Any], context: Context) -> str:
    parts: list[str] = []
    for child in node.get("content") or []:
        kind = child.get("type")
        attrs = child.get("attrs") or {}
        if kind == "hardBreak":
            parts.append("  \n")
        elif kind == "taskReference":
            parts.append(_md_escape(context.tasks.get(str(attrs.get("taskId")), UNAVAILABLE)))
        elif kind == "pageReference":
            title, path = context.pages.get(str(attrs.get("pageId")), (UNAVAILABLE, ""))
            parts.append(f"[{_md_escape(title)}]({path})" if path else UNAVAILABLE)
        elif kind == "text":
            text = child.get("text", "")
            marks = {mark["type"]: mark.get("attrs") or {} for mark in child.get("marks") or []}
            if "code" in marks:
                fence = "`" * (max((len(run) for run in re.findall("`+", text)), default=0) + 1)
                formatted = f"{fence}{text}{fence}" if len(fence) == 1 else f"{fence} {text} {fence}"
            else:
                # Markdown does not allow spaces just inside these markers.
                core = text.strip()
                before = text[: len(text) - len(text.lstrip())]
                after = text[len(text.rstrip()) :] if core else ""
                formatted = _md_escape(core)
                for name, marker in (("bold", "**"), ("italic", "*"), ("strike", "~~")):
                    if name in marks and core:
                        formatted = f"{marker}{formatted}{marker}"
                formatted = f"{before}{formatted}{after}"
            href = marks.get("link", {}).get("href")
            if href and is_safe_link(href):
                formatted = f"[{formatted}](<{quote(href, safe=':/?#[]@!$&()*+,;=%~')}>)"
            parts.append(formatted)
    return "".join(parts)


def _indent(text: str, prefix: str) -> str:
    return "\n".join(f"{prefix}{line}" if line else "" for line in text.split("\n"))


def _md_list(node: dict[str, Any], context: Context, toc: str) -> str:
    items: list[str] = []
    start = (node.get("attrs") or {}).get("start")
    number = start if isinstance(start, int) else 1
    for item in node.get("content") or []:
        if node["type"] == "orderedList":
            marker = f"{number}. "
            number += 1
        elif node["type"] == "taskList":
            marker = f"- [{'x' if (item.get('attrs') or {}).get('checked') else ' '}] "
        else:
            marker = "- "
        pad = " " * (2 if node["type"] == "taskList" else len(marker))
        text = _indent(_md_blocks(item, context, toc), pad)
        items.append(marker + text.lstrip())
    return "\n".join(items)


def _md_table(node: dict[str, Any], context: Context, toc: str) -> str:
    """Markdown tables have no merged cells, so the cells a merged one covers are empty."""
    grid: list[dict[int, str]] = []
    covered: dict[tuple[int, int], bool] = {}
    for row_index, row in enumerate(node.get("content") or []):
        cells: dict[int, str] = {}
        column = 0
        for cell in row.get("content") or []:
            while covered.get((row_index, column)):
                column += 1
            attrs = cell.get("attrs") or {}
            text = _md_blocks(cell, context, toc)
            cells[column] = re.sub(r"\s*\n+\s*", "<br>", text.strip())
            for row_offset in range(int(attrs.get("rowspan") or 1)):
                for column_offset in range(int(attrs.get("colspan") or 1)):
                    covered[(row_index + row_offset, column + column_offset)] = True
            column += int(attrs.get("colspan") or 1)
        grid.append(cells)
    width = max((column + 1 for _row, column in covered), default=0)
    if not width:
        return ""
    lines = [
        "| " + " | ".join(cells.get(column, "") for column in range(width)) + " |" for cells in grid
    ]
    return "\n".join([lines[0], "|" + " --- |" * width, *lines[1:]])


def _md_blocks(node: dict[str, Any], context: Context, toc: str) -> str:
    blocks = [_md(child, context, toc) for child in node.get("content") or []]
    return "\n\n".join(block for block in blocks if block.strip())


def _md(node: dict[str, Any], context: Context, toc: str) -> str:
    kind = node.get("type")
    attrs = node.get("attrs") or {}
    if kind == "paragraph":
        return _md_inline(node, context)
    if kind == "heading":
        level = min(max(int(attrs.get("level") or 1), 1), 4)
        return f"{'#' * (level + 1)} {_md_inline(node, context)}"
    if kind in ("bulletList", "orderedList", "taskList"):
        return _md_list(node, context, toc)
    if kind == "codeBlock":
        text = "".join(child.get("text", "") for child in node.get("content") or [])
        fence = "`" * max(3, max((len(run) for run in re.findall("`+", text)), default=0) + 1)
        language = attrs.get("language")
        label = language if isinstance(language, str) and re.fullmatch(r"[\w+#-]+", language) else ""
        return f"{fence}{label}\n{text}\n{fence}"
    if kind == "horizontalRule":
        return "---"
    if kind == "tableOfContents":
        return toc
    if kind == "image":
        source = context.image_source(image_attachment_id(node))
        alt = _md_escape(str(attrs.get("alt") or ""))
        return f"![{alt}]({source})" if source else UNAVAILABLE
    if kind == "fileAttachment":
        attachment_id = uuid.UUID(str(attrs["attachmentId"]))
        if attachment_id not in context.files:
            return UNAVAILABLE
        name = _md_escape(context.files[attachment_id].original_name)
        return f"[{name}]({context.file_url(attachment_id)})"
    if kind == "docButton":
        label, href = _md_escape(str(attrs.get("label") or "")), attrs.get("href")
        if href and is_safe_link(href):
            return f"[{label}](<{quote(href, safe=':/?#[]@!$&()*+,;=%~')}>)"
        return label
    if kind == "pullQuote":
        return _indent(_md_inline(node, context), "> ")
    if kind in ("blockquote", "banner"):
        return "\n".join(f"> {line}".rstrip() for line in _md_blocks(node, context, toc).split("\n"))
    if kind == "table":
        return _md_table(node, context, toc)
    # Columns and toggles have no Markdown version, so their blocks follow each other.
    return _md_blocks(node, context, toc)


def _page_markdown(page: DocPage, context: Context) -> str:
    content = _with_synced(page.content, context)
    toc = "\n".join(
        f"{'  ' * (level - 1)}- {_md_escape(text)}" for level, text in _headings(content)
    )
    icon = f"{page.icon} " if page.icon else ""
    parts = [f"# {icon}{_md_escape(page.title)}"]
    if page.subtitle:
        parts.append(f"*{_md_escape(page.subtitle)}*")
    parts.append(_md_blocks(content, context, toc))
    return "\n\n".join(part for part in parts if part.strip())


# Requests


def _in_order(pages: list[DocPage]) -> list[DocPage]:
    """Each page followed by its subpages."""
    children: dict[uuid.UUID | None, list[DocPage]] = {}
    for page in sorted(pages, key=lambda item: (item.position, str(item.id))):
        children.setdefault(page.parent_page_id, []).append(page)
    ordered: list[DocPage] = []
    stack = list(reversed(children.get(None, [])))
    while stack:
        page = stack.pop()
        ordered.append(page)
        stack.extend(reversed(children.get(page.id, [])))
    return ordered


def _respond(
    db: Session, user_id: uuid.UUID, title: str, pages: list[DocPage], format_: ExportFormat
) -> Response:
    context = _load_context(db, user_id, pages)
    if format_ == "html":
        text, media_type, extension = _to_html(title, pages, context), "text/html", "html"
    else:
        text = "\n\n---\n\n".join(_page_markdown(page, context) for page in pages) + "\n"
        media_type, extension = "text/markdown", "md"
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", title).strip()[:100] or "document"
    return Response(
        text,
        media_type=f"{media_type}; charset=utf-8",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(f'{name}.{extension}')}",
            "X-Content-Type-Options": "nosniff",
        },
    )


def export_page(
    db: Session, user_id: uuid.UUID, page_id: uuid.UUID, format_: ExportFormat
) -> Response:
    page, _doc = get_page_for_user(db, user_id, page_id)
    return _respond(db, user_id, page.title, [page], format_)


def export_doc(
    db: Session, user_id: uuid.UUID, doc_id: uuid.UUID, format_: ExportFormat
) -> Response:
    doc, _role = get_doc_for_user(db, user_id, doc_id)
    pages = db.scalars(
        select(DocPage).join(Doc, Doc.id == DocPage.doc_id).where(
            DocPage.doc_id == doc.id, DocPage.kind == "page"
        )
    ).all()
    return _respond(db, user_id, doc.title, _in_order(list(pages)), format_)
