import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { setAttributes } from "./doc-commands";
import { findBlock, isFromYjs, saveBlock, type SavedBlock } from "./positions";

// Headings hide everything up to the next heading of the same or a higher level. Toggles hide
// everything after their first block.
//
// People who can edit open and close them for everyone. Readers only do it for themselves, and so
// does following a link or comment into a closed one. Those are the overrides.

interface Override {
  block: SavedBlock;
  pos: number;
  collapsed: boolean;
}

interface CollapseState {
  overrides: Override[];
  decorations: DecorationSet;
}

const collapseKey = new PluginKey<CollapseState>("docCollapse");

const canCollapse = (node: ProseMirrorNode) => ["heading", "toggle"].includes(node.type.name);

function isClosed(overrides: Override[], node: ProseMirrorNode, pos: number): boolean {
  if (!canCollapse(node)) return false;
  return (
    overrides.find((override) => override.pos === pos)?.collapsed ?? Boolean(node.attrs.collapsed)
  );
}

function decorate(doc: ProseMirrorNode, overrides: Override[]): DecorationSet {
  const decorations: Decoration[] = [];
  const visit = (parent: ProseMirrorNode, start: number) => {
    /** The level of the closed heading above. Null if nothing is hidden here. */
    let hiddenBy: number | null = null;
    parent.forEach((node, offset) => {
      const pos = start + offset;
      const end = pos + node.nodeSize;
      if (node.type.name === "heading" && hiddenBy !== null && node.attrs.level <= hiddenBy) {
        hiddenBy = null;
      }
      if (hiddenBy !== null) {
        decorations.push(Decoration.node(pos, end, { class: "doc-hidden" }));
        return;
      }
      if (isClosed(overrides, node, pos)) {
        decorations.push(Decoration.node(pos, end, { class: "is-collapsed" }, { collapsed: true }));
        if (node.type.name === "heading") hiddenBy = node.attrs.level as number;
      }
      if (!node.isTextblock && !node.isAtom) visit(node, pos + 1);
    });
  };
  visit(doc, 0);
  return DecorationSet.create(doc, decorations);
}

export function collapsePlugin(): Plugin {
  return new Plugin<CollapseState>({
    key: collapseKey,
    state: {
      init: (_config, state) => ({ overrides: [], decorations: decorate(state.doc, []) }),
      apply(transaction, value, _oldState, newState) {
        const changed = transaction.getMeta(collapseKey) as Override[] | undefined;
        if (!changed && !transaction.docChanged) return value;
        let overrides = changed ?? value.overrides;
        if (transaction.docChanged) {
          overrides = overrides.flatMap((override) => {
            const pos = isFromYjs(transaction)
              ? findBlock(newState, override.block)?.pos
              : transaction.mapping.map(override.pos);
            return pos === undefined ? [] : [{ ...override, pos }];
          });
        }
        return { overrides, decorations: decorate(newState.doc, overrides) };
      },
    },
    props: {
      decorations: (state) => collapseKey.getState(state)?.decorations,
    },
  });
}

export function isCollapsed(state: EditorState, pos: number): boolean {
  const node = state.doc.nodeAt(pos);
  return node !== null && isClosed(collapseKey.getState(state)?.overrides ?? [], node, pos);
}

function setOverrides(editor: Editor, positions: number[], collapsed: boolean | null): void {
  const { state } = editor;
  const others = (collapseKey.getState(state)?.overrides ?? []).filter(
    (override) => !positions.includes(override.pos),
  );
  const added = positions.flatMap((pos) => {
    const block = collapsed === null ? null : saveBlock(state, pos);
    return block && collapsed !== null ? [{ block, pos, collapsed }] : [];
  });
  editor.view.dispatch(state.tr.setMeta(collapseKey, [...others, ...added]));
}

export function toggleCollapsed(editor: Editor, pos: number): void {
  const collapsed = !isCollapsed(editor.state, pos);
  if (!editor.isEditable) {
    setOverrides(editor, [pos], collapsed);
    return;
  }
  setOverrides(editor, [pos], null);
  setAttributes(editor, pos, { collapsed: collapsed || null });
}

/** The headings and toggles that can hide this position. */
function hiddenBy(doc: ProseMirrorNode, pos: number): number[] {
  const $pos = doc.resolve(Math.min(pos, doc.content.size));
  const found: number[] = [];
  for (let depth = 0; depth <= $pos.depth; depth += 1) {
    const parent = $pos.node(depth);
    const index = $pos.index(depth);
    if (parent.type.name === "toggle" && index > 0) found.push($pos.before(depth));
    if (index >= parent.childCount) continue;
    const child = parent.child(index);
    let level = child.type.name === "heading" ? (child.attrs.level as number) : Infinity;
    let start = $pos.posAtIndex(index, depth);
    for (let before = index - 1; before >= 0; before -= 1) {
      const node = parent.child(before);
      start -= node.nodeSize;
      if (node.type.name === "heading" && node.attrs.level < level) {
        level = node.attrs.level as number;
        found.push(start);
      }
    }
  }
  return found;
}

/** Opens whatever hides this position, only for this person. */
export function reveal(editor: Editor, pos: number): void {
  const closed = hiddenBy(editor.state.doc, pos).filter((item) => isCollapsed(editor.state, item));
  if (closed.length) setOverrides(editor, closed, false);
}

/** Opens what hides this position, scrolls to it and puts the cursor there. */
export function goTo(editor: Editor, pos: number, { focus = true } = {}): void {
  reveal(editor, pos);
  if (focus) editor.commands.setTextSelection(pos);
  const { node } = editor.view.domAtPos(pos);
  const element = node instanceof Element ? node : node.parentElement;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element?.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
  if (focus) editor.view.focus();
}

export interface OutlineItem {
  text: string;
  level: number;
}

/** The page's headings, in order. Empty ones are left out. */
export function outline(doc: ProseMirrorNode): (OutlineItem & { pos: number })[] {
  const items: (OutlineItem & { pos: number })[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading" && node.textContent.trim()) {
      items.push({ text: node.textContent.trim(), level: node.attrs.level as number, pos });
    }
    return !node.isTextblock;
  });
  return items;
}
