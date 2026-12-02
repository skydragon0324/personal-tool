import { Extension, Mark, Node, mergeAttributes, type Extensions } from "@tiptap/core";
import { Color } from "@tiptap/extension-color";
import FontFamily from "@tiptap/extension-font-family";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle } from "@tiptap/extension-text-style";
import Underline from "@tiptap/extension-underline";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";

import { isAllowedImage, isAllowedLink, isId } from "../utils/doc-content";
import { safeColor, safeFont } from "./colors";
import { safeIcon } from "./icons";
import { isFromYjs } from "./positions";

/**
 * Raise this when a node, mark or setting is added, here and in the backend (`doc_content.py`).
 * Yjs deletes what an editor does not know, so the server refuses editors with another one.
 *
 * For the same reason, new blocks must allow any number of children. Two people's edits can
 * together leave a block empty, or with a ninth column, and it must not disappear because of that.
 * Limits belong in the commands.
 */
export const FORMAT_VERSION = 3;
export const MAX_COLUMNS = 8;
export const MAX_INDENT = 8;

const TEXT_ALIGN = ["left", "center", "right", "justify"];
const CELL_ALIGN = ["left", "center", "right"];
const VERTICAL_ALIGN = ["top", "middle", "bottom"];
const LAYOUT_ALIGN = ["top", "center", "bottom"];

function oneOf(value: unknown, allowed: readonly string[]): string | null {
  return typeof value === "string" && allowed.includes(value) ? value : null;
}

/** For plugins that change the content by themselves. They must not react to other people's edits:
 * everyone's editor would make the same change. */
function onlyOwnEdits(plugin: Plugin): Plugin {
  const { appendTransaction } = plugin.spec;
  if (!appendTransaction) return plugin;
  return new Plugin({
    ...plugin.spec,
    appendTransaction(transactions, oldState, newState) {
      if (transactions.some((item) => item.docChanged && isFromYjs(item))) return null;
      return appendTransaction.call(this, transactions, oldState, newState);
    },
  });
}

/** An attribute that is a style, checked when read from HTML and when shown. */
function styleAttribute(property: string, clean: (value: unknown) => string | null) {
  return {
    default: null,
    parseHTML: (element: HTMLElement) => clean(element.style.getPropertyValue(property)),
    renderHTML: (value: unknown) => {
      const cleaned = clean(value);
      return cleaned ? { style: `${property}: ${cleaned}` } : {};
    },
  };
}

/** Adds `renderHTML` for the attribute's own name, as Tiptap gives it every attribute. */
function styleAttributes(
  attributes: Record<string, [property: string, clean: (value: unknown) => string | null]>,
) {
  return Object.fromEntries(
    Object.entries(attributes).map(([name, [property, clean]]) => {
      const attribute = styleAttribute(property, clean);
      return [
        name,
        {
          ...attribute,
          renderHTML: (values: Record<string, unknown>) => attribute.renderHTML(values[name]),
        },
      ];
    }),
  );
}

/** `data-color`, and a CSS variable for the stylesheet to use. */
const accentColor = {
  default: null,
  parseHTML: (element: HTMLElement) => safeColor(element.getAttribute("data-color")),
  renderHTML: ({ color }: Record<string, unknown>) => {
    const safe = safeColor(color);
    return safe ? { "data-color": safe, style: `--doc-color: ${safe}` } : {};
  },
};

/** `data-icon`, for the stylesheet to draw. */
const iconAttribute = {
  default: null,
  parseHTML: (element: HTMLElement) => safeIcon(element.getAttribute("data-icon")),
  renderHTML: ({ icon }: Record<string, unknown>) => {
    const safe = safeIcon(icon);
    return safe ? { "data-icon": safe } : {};
  },
};

/** True or null, as `data-collapsed`. */
const collapsedAttribute = {
  default: null,
  parseHTML: (element: HTMLElement) => (element.hasAttribute("data-collapsed") ? true : null),
  renderHTML: ({ collapsed }: Record<string, unknown>) =>
    collapsed ? { "data-collapsed": "" } : {},
};

// Formatting

const FontSize = Extension.create({
  name: "fontSize",
  addGlobalAttributes() {
    return [
      {
        types: ["textStyle"],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element) => /^(\d{1,3})px$/.exec(element.style.fontSize)?.[1] ?? null,
            renderHTML: ({ fontSize }) =>
              /^\d{1,3}$/.test(String(fontSize)) ? { style: `font-size: ${fontSize}px` } : {},
          },
        },
      },
    ];
  },
});

const SafeFontFamily = FontFamily.extend({
  addGlobalAttributes() {
    return [
      {
        types: ["textStyle"],
        attributes: styleAttributes({ fontFamily: ["font-family", safeFont] }),
      },
    ];
  },
});

const SafeColor = Color.extend({
  addGlobalAttributes() {
    return [
      { types: ["textStyle"], attributes: styleAttributes({ color: ["color", safeColor] }) },
    ];
  },
});

const SafeHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element) =>
          safeColor(element.getAttribute("data-color")) ?? safeColor(element.style.backgroundColor),
        renderHTML: ({ color }) => {
          const safe = safeColor(color);
          return safe
            ? { "data-color": safe, style: `background-color: ${safe}; color: inherit` }
            : {};
        },
      },
    };
  },
});

const SafeTextAlign = TextAlign.extend({
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: styleAttributes({
          textAlign: ["text-align", (value) => oneOf(value, TEXT_ALIGN)],
        }),
      },
    ];
  },
});

function indentLevel(value: unknown): number | null {
  const level = Number(value);
  return Number.isInteger(level) && level > 0 ? Math.min(level, MAX_INDENT) : null;
}

const BlockSettings = Extension.create({
  name: "blockSettings",
  addGlobalAttributes() {
    return [
      {
        types: ["heading", "paragraph"],
        attributes: {
          indent: {
            default: null,
            parseHTML: (element) => indentLevel(element.getAttribute("data-indent")),
            renderHTML: ({ indent }) => {
              const level = indentLevel(indent);
              return level
                ? { "data-indent": level, style: `margin-left: ${level * 1.5}rem` }
                : {};
            },
          },
        },
      },
      { types: ["heading", "toggle"], attributes: { collapsed: collapsedAttribute } },
      { types: ["heading", "banner"], attributes: { icon: iconAttribute } },
    ];
  },
});

const Badge = Mark.create({
  name: "badge",
  inclusive: false,
  addAttributes() {
    return { color: accentColor };
  },
  parseHTML() {
    // Not a span: those are also read as text styles, so one of the two would be lost.
    return [{ tag: "small[data-badge]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["small", mergeAttributes({ "data-badge": "", class: "doc-badge" }, HTMLAttributes), 0];
  },
});

const SafeLink = Link.extend({
  addProseMirrorPlugins() {
    return (this.parent?.() ?? []).map(onlyOwnEdits);
  },
});

// Blocks

const DocImage = Image.extend({
  renderHTML({ HTMLAttributes }) {
    // The browser must never ask another site for an image, even before it can be removed.
    const { src, ...rest } = HTMLAttributes;
    return ["img", isAllowedImage(src) ? { ...rest, src } : rest];
  },
});

const cellAttributes = styleAttributes({
  backgroundColor: ["background-color", safeColor],
  verticalAlign: ["vertical-align", (value) => oneOf(value, VERTICAL_ALIGN)],
  cellAlign: ["text-align", (value) => oneOf(value, CELL_ALIGN)],
});

const DocTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes };
  },
});

const DocTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes };
  },
});

const DocTable = Table.extend({
  addProseMirrorPlugins() {
    return (this.parent?.() ?? []).map(onlyOwnEdits);
  },
});

/** A block that contains other blocks. */
function container(name: string, marker: string, className: string, content = "block*") {
  return Node.create({
    name,
    group: "block",
    content,
    defining: true,
    parseHTML() {
      return [{ tag: `div[${marker}]` }];
    },
    renderHTML({ HTMLAttributes }) {
      return ["div", mergeAttributes({ [marker]: "", class: className }, HTMLAttributes), 0];
    },
  });
}

const ColumnLayout = container(
  "columnLayout",
  "data-column-layout",
  "doc-columns",
  "column*",
).extend({
  isolating: true,
  addAttributes() {
    return {
      align: {
        default: "top",
        parseHTML: (element) => oneOf(element.getAttribute("data-align"), LAYOUT_ALIGN) ?? "top",
        renderHTML: ({ align }) => ({ "data-align": oneOf(align, LAYOUT_ALIGN) ?? "top" }),
      },
    };
  },
});

/** A column's share of the layout's width. 1 unless it was resized. */
export function columnShare(width: unknown): number {
  return typeof width === "number" && width > 0 && width < 1000 ? width : 1;
}

const Column = container("column", "data-column", "doc-column").extend({
  // Only in a layout, so not in the "block" group.
  group: "",
  isolating: true,
  addAttributes() {
    return {
      ...styleAttributes({ background: ["background-color", safeColor] }),
      width: {
        default: null,
        parseHTML: (element) => {
          const width = Number(element.getAttribute("data-width"));
          return width > 0 ? columnShare(width) : null;
        },
        renderHTML: ({ width }) => ({
          ...(width === null ? {} : { "data-width": columnShare(width) }),
          style: `flex: ${columnShare(width)} 1 0`,
        }),
      },
    };
  },
});

/** Its first block is always shown. The others can be hidden. */
const Toggle = container("toggle", "data-toggle", "doc-toggle");

const Banner = container("banner", "data-banner", "doc-banner").extend({
  addAttributes() {
    return { color: accentColor };
  },
});

const PullQuote = Node.create({
  name: "pullQuote",
  group: "block",
  content: "inline*",
  defining: true,
  parseHTML() {
    // Before ordinary quotes, which use the same element.
    return [{ tag: "blockquote[data-pull-quote]", priority: 60 }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "blockquote",
      mergeAttributes({ "data-pull-quote": "", class: "doc-pull-quote" }, HTMLAttributes),
      0,
    ];
  },
});

/** A node with no text of its own, only settings. `attributes` are their names in HTML. */
function atom(
  name: string,
  marker: string,
  attributes: Record<string, string>,
  { inline = false }: { inline?: boolean } = {},
) {
  const tag = inline ? "span" : "div";
  return Node.create({
    name,
    group: inline ? "inline" : "block",
    inline,
    atom: true,
    addAttributes() {
      return Object.fromEntries(
        Object.entries(attributes).map(([attribute, html]) => [
          attribute,
          {
            default: null,
            parseHTML: (element: HTMLElement) => element.getAttribute(html),
            renderHTML: (values: Record<string, unknown>) =>
              typeof values[attribute] === "string" ? { [html]: values[attribute] } : {},
          },
        ]),
      );
    },
    parseHTML() {
      return [{ tag: `${tag}[${marker}]` }];
    },
    renderHTML({ HTMLAttributes }) {
      return [tag, mergeAttributes({ [marker]: "" }, HTMLAttributes)];
    },
  });
}

/** Interactive blocks. `doc-editor.tsx` adds the components that show them. */
export const ATOMS = {
  taskReference: atom(
    "taskReference",
    "data-task-reference",
    { taskId: "data-task-reference" },
    { inline: true },
  ),
  pageReference: atom(
    "pageReference",
    "data-page-reference",
    { pageId: "data-page-reference" },
    { inline: true },
  ),
  fileAttachment: atom("fileAttachment", "data-file-attachment", {
    attachmentId: "data-file-attachment",
    name: "data-name",
  }),
  docButton: atom("docButton", "data-doc-button", { label: "data-label", href: "data-href" }),
  tableOfContents: atom("tableOfContents", "data-table-of-contents", {}),
  syncedBlock: atom("syncedBlock", "data-synced-block", { syncedId: "data-synced-block" }),
};

const REFERENCE_IDS: Record<string, string> = {
  taskReference: "taskId",
  pageReference: "pageId",
  syncedBlock: "syncedId",
  fileAttachment: "attachmentId",
};
const NEVER_EMPTY = new Set(["column", "toggle", "banner"]);

/**
 * Keeps the content valid after this person's own edits, however they were made: typed, pasted or
 * dropped. It removes what the server does not accept, such as images from other sites, and gives
 * empty containers a line to write on.
 */
const ContentGuard = Extension.create<{ insideSyncedBlock: boolean }>({
  name: "contentGuard",
  addOptions() {
    return { insideSyncedBlock: false };
  },
  addProseMirrorPlugins() {
    const { editor, options } = this;
    const notAllowed = (name: string, attrs: Record<string, unknown>) => {
      if (name === "image") return !isAllowedImage(attrs.src);
      // A synced block inside another could contain itself.
      if (name === "syncedBlock" && options.insideSyncedBlock) return true;
      return name in REFERENCE_IDS && !isId(attrs[REFERENCE_IDS[name]]);
    };

    return [
      onlyOwnEdits(
        new Plugin({
          // Readers never change the page. If something did, it could never be saved.
          filterTransaction: (transaction) =>
            !transaction.docChanged || editor.isEditable || isFromYjs(transaction),
          appendTransaction: (transactions, _oldState, state) => {
            if (!editor.isEditable || !transactions.some((item) => item.docChanged)) return null;
            const tr = state.tr;
            const changes: { pos: number; remove: number }[] = [];
            state.doc.descendants((node, pos) => {
              const { name } = node.type;
              if (
                notAllowed(name, node.attrs) ||
                (name === "columnLayout" && node.childCount === 0)
              ) {
                changes.push({ pos, remove: node.nodeSize });
                return false;
              }
              if (NEVER_EMPTY.has(name) && node.childCount === 0) {
                changes.push({ pos: pos + 1, remove: 0 });
              }
              for (const mark of node.marks) {
                if (mark.type.name === "link" && !isAllowedLink(mark.attrs.href)) {
                  tr.removeMark(pos, pos + node.nodeSize, mark);
                }
              }
              return true;
            });
            // From the end, so the earlier positions stay correct.
            for (const { pos, remove } of changes.reverse()) {
              if (remove) tr.delete(pos, pos + remove);
              else tr.insert(pos, state.schema.nodes.paragraph.create());
            }
            return tr.docChanged ? tr : null;
          },
        }),
      ),
    ];
  },
});

/** Everything a page can contain. `atoms` can replace `ATOMS` with ones that have components. */
export function docSchema({
  atoms = Object.values(ATOMS),
  insideSyncedBlock = false,
}: { atoms?: Extensions; insideSyncedBlock?: boolean } = {}): Extensions {
  return [
    StarterKit.configure({
      // Undo must only undo this person's own edits, so Yjs does it.
      history: false,
      heading: { levels: [1, 2, 3, 4] },
      dropcursor: { color: "var(--app-primary)", width: 3 },
    }),
    Underline,
    SafeLink.configure({ openOnClick: false, isAllowedUri: (url) => isAllowedLink(url) }),
    TextStyle,
    FontSize,
    SafeFontFamily,
    SafeColor,
    SafeHighlight.configure({ multicolor: true }),
    Badge,
    SafeTextAlign.configure({ types: ["heading", "paragraph", "pullQuote"] }),
    BlockSettings,
    TaskList,
    TaskItem.configure({ nested: true }),
    DocImage.configure({ inline: false, allowBase64: false }),
    DocTable.configure({ resizable: true, renderWrapper: true, cellMinWidth: 80 }),
    TableRow,
    DocTableHeader,
    DocTableCell,
    ColumnLayout,
    Column,
    Toggle,
    Banner,
    PullQuote,
    ...atoms,
    ContentGuard.configure({ insideSyncedBlock }),
  ];
}
