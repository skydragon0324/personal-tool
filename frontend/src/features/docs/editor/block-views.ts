import type { Editor } from "@tiptap/core";
import { DOMSerializer, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { Decoration, NodeView, NodeViewConstructor } from "@tiptap/pm/view";

import { t } from "@/i18n";

import { toggleCollapsed } from "./collapse";
import { columnPlace, moveColumnEdge, setColumnWidths } from "./doc-commands";
import { columnShare } from "./doc-schema";

// How headings, toggles and columns look in the editor. These use plain elements, because pages can
// have many headings.

function element(tag: string, className: string): HTMLElement {
  const created = document.createElement(tag);
  created.className = className;
  return created;
}

/** The same element as when the block is copied. */
function render(node: ProseMirrorNode): HTMLElement {
  const toDOM = node.type.spec.toDOM;
  if (!toDOM) throw new Error(`${node.type.name} cannot be shown`);
  return DOMSerializer.renderSpec(document, toDOM(node)).dom as HTMLElement;
}

/** What these views have in common. `control` is the part that does not belong to the text. */
function view(
  node: ProseMirrorNode,
  dom: HTMLElement,
  contentDOM: HTMLElement,
  control: HTMLElement,
  onDecorations?: (decorations: readonly Decoration[]) => void,
): NodeView {
  let current = node;
  control.contentEditable = "false";
  return {
    dom,
    contentDOM,
    update(next, decorations) {
      // With other settings, a new view is simpler than changing this one.
      if (!next.sameMarkup(current)) return false;
      current = next;
      onDecorations?.(decorations);
      return true;
    },
    stopEvent: (event) => event.target instanceof Node && control.contains(event.target),
    ignoreMutation: (mutation) =>
      mutation.type !== "selection" && !contentDOM.contains(mutation.target),
  };
}

function collapseButton(editor: Editor, getPos: () => number | undefined) {
  const button = element("button", "doc-collapse");
  button.setAttribute("type", "button");
  button.setAttribute("aria-label", t("docEditor.showOrHide"));
  button.textContent = "›";
  button.addEventListener("click", () => {
    const pos = getPos();
    if (pos !== undefined) toggleCollapsed(editor, pos);
  });
  const show = (decorations: readonly Decoration[]) => {
    const collapsed = decorations.some((item) => Boolean(item.spec.collapsed));
    button.setAttribute("aria-expanded", String(!collapsed));
  };
  return { button, show };
}

/** Lets the edge before a column be dragged with a mouse, pen or finger. */
function makeResizable(
  editor: Editor,
  dom: HTMLElement,
  edge: HTMLElement,
  getPos: () => number | undefined,
): void {
  const findPlace = () => {
    const pos = getPos();
    return pos === undefined ? null : columnPlace(editor.state.doc, pos);
  };

  edge.addEventListener("pointerdown", (down) => {
    const layout = dom.parentElement;
    const start = findPlace();
    if (!layout || !start?.index || !editor.isEditable || down.button !== 0) return;
    down.preventDefault();
    edge.setPointerCapture(down.pointerId);
    edge.classList.add("is-dragging");
    const shares = start.layout.node.children.map((column) => columnShare(column.attrs.width));
    const columns = Array.from(layout.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement,
    );
    const total = layout.getBoundingClientRect().width || 1;
    let widths: number[] | null = null;

    const show = (values: number[]) =>
      columns.forEach((column, index) => {
        column.style.flex = `${values[index] ?? 1} 1 0`;
      });
    const onMove = (event: PointerEvent) => {
      widths = moveColumnEdge(shares, start.index - 1, (event.clientX - down.clientX) / total);
      show(widths);
    };
    const finish = (save: boolean) => {
      edge.removeEventListener("pointermove", onMove);
      edge.removeEventListener("pointerup", onUp);
      edge.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      edge.classList.remove("is-dragging");
      // Back to the widths in the page. Saving then changes them in the usual way.
      show(shares);
      const now = findPlace();
      // Not if someone has added or removed a column in the meantime.
      if (save && widths && now?.layout.node.childCount === shares.length) {
        setColumnWidths(editor, now.layout.pos, widths);
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish(false);
    };
    edge.addEventListener("pointermove", onMove);
    edge.addEventListener("pointerup", onUp);
    edge.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  });
}

export function blockViewsPlugin(editor: Editor): Plugin {
  const heading: NodeViewConstructor = (node, _view, getPos, decorations) => {
    const dom = element("div", "doc-heading");
    const text = render(node);
    const { button, show } = collapseButton(editor, getPos);
    show(decorations);
    dom.append(text, button);
    return view(node, dom, text, button, show);
  };

  const toggle: NodeViewConstructor = (node, _view, getPos, decorations) => {
    const dom = render(node);
    const content = element("div", "doc-toggle-content");
    const { button, show } = collapseButton(editor, getPos);
    show(decorations);
    dom.append(button, content);
    return view(node, dom, content, button, show);
  };

  const column: NodeViewConstructor = (node, _view, getPos) => {
    const dom = render(node);
    const content = element("div", "doc-column-content");
    const edge = element("div", "doc-column-edge");
    // The column's menu does the same with the keyboard.
    edge.setAttribute("aria-hidden", "true");
    makeResizable(editor, dom, edge, getPos);
    dom.append(edge, content);
    return view(node, dom, content, edge);
  };

  return new Plugin({ props: { nodeViews: { heading, toggle, column } } });
}
