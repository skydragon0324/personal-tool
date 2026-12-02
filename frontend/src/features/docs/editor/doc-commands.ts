import type { Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import {
  CellSelection,
  TableMap,
  cellAround,
  moveTableColumn,
  moveTableRow,
} from "@tiptap/pm/tables";

import { columnShare, MAX_COLUMNS, MAX_INDENT } from "./doc-schema";

// Each command returns false if it cannot do anything. They take the position of a block, found
// just before: another person's edit can move it.

export interface Found {
  pos: number;
  node: ProseMirrorNode;
}

/** Blocks inside these can be moved one by one. A table moves as a whole. */
const CONTAINERS = new Set([
  "doc",
  "column",
  "toggle",
  "banner",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
]);

const STARTED_BY_FIRST = new Set(["toggle", "banner", "blockquote"]);

function dispatch(editor: Editor, tr: Transaction): true {
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** A copy with nothing shared with the original. */
function copyOf(node: ProseMirrorNode): ProseMirrorNode {
  return node.type.schema.nodeFromJSON(node.toJSON());
}

/** The block at a position: the smallest one that can be moved by itself. */
export function blockAt(doc: ProseMirrorNode, pos: number): Found | null {
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  const found = (depth: number): Found => ({ pos: $pos.before(depth), node: $pos.node(depth) });
  // Right before an image, for example, which is itself the block.
  if ($pos.nodeAfter?.isBlock && CONTAINERS.has($pos.parent.type.name)) {
    return { pos: $pos.pos, node: $pos.nodeAfter };
  }
  // In a table, the block is the table.
  for (let depth = 1; depth <= $pos.depth; depth += 1) {
    if ($pos.node(depth).type.name === "table") return found(depth);
  }
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const parent = $pos.node(depth - 1);
    if (!CONTAINERS.has(parent.type.name)) continue;
    // The first line of a toggle, banner or quote stands for all of it.
    if (STARTED_BY_FIRST.has(parent.type.name) && $pos.index(depth - 1) === 0) continue;
    return found(depth);
  }
  return null;
}

/** The closest block of this type around a position. */
export function closest(doc: ProseMirrorNode, pos: number, type: string): Found | null {
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  if ($pos.nodeAfter?.type.name === type) return { pos: $pos.pos, node: $pos.nodeAfter };
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === type) {
      return { pos: $pos.before(depth), node: $pos.node(depth) };
    }
  }
  return null;
}

export function selectedBlock(state: EditorState): Found | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    return { pos: selection.from, node: selection.node };
  }
  return blockAt(state.doc, selection.from);
}

export function selectBlock(editor: Editor, pos: number): void {
  const { state } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return;
  const selection = NodeSelection.isSelectable(node)
    ? NodeSelection.create(state.doc, pos)
    : Selection.near(state.doc.resolve(pos + 1));
  editor.view.dispatch(state.tr.setSelection(selection));
}

/** Copies a block, ready to paste it on any page. False if the browser did not allow it. */
export function copyBlock(editor: Editor, pos: number): boolean {
  selectBlock(editor, pos);
  editor.view.focus();
  // Unlike `navigator.clipboard`, this also works without HTTPS.
  return document.execCommand("copy");
}

/** Keeps the same thing selected after its block has moved. */
function selectAgain(tr: Transaction, before: Selection, from: number, to: number): void {
  const shift = to - from;
  if (before instanceof NodeSelection) {
    tr.setSelection(NodeSelection.create(tr.doc, before.from + shift));
  } else if (before instanceof TextSelection) {
    tr.setSelection(TextSelection.create(tr.doc, before.anchor + shift, before.head + shift));
  } else {
    tr.setSelection(Selection.near(tr.doc.resolve(to + 1)));
  }
}

export function canMove(doc: ProseMirrorNode, pos: number, direction: -1 | 1): boolean {
  const $pos = doc.resolve(pos);
  const index = $pos.index() + direction;
  return index >= 0 && index < $pos.parent.childCount;
}

/** Swaps a block with the one before or after it. */
export function moveBlock(editor: Editor, pos: number, direction: -1 | 1): boolean {
  const { state } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node || !canMove(state.doc, pos, direction)) return false;
  const $pos = state.doc.resolve(pos);
  const other = $pos.parent.child($pos.index() + direction);
  const target = direction === -1 ? pos - other.nodeSize : pos + other.nodeSize;
  const tr = state.tr.delete(pos, pos + node.nodeSize).insert(target, node);
  const { selection } = state;
  if (selection.from >= pos && selection.to <= pos + node.nodeSize) {
    selectAgain(tr, selection, pos, target);
  }
  return dispatch(editor, tr);
}

export function duplicateBlock(editor: Editor, pos: number): boolean {
  const { state } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  const after = pos + node.nodeSize;
  const tr = state.tr.insert(after, copyOf(node));
  if (NodeSelection.isSelectable(node)) tr.setSelection(NodeSelection.create(tr.doc, after));
  return dispatch(editor, tr);
}

export function deleteBlock(editor: Editor, pos: number): boolean {
  const { state } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  let from = pos;
  let to = pos + node.nodeSize;
  // Without its last item, a list goes too.
  const $pos = state.doc.resolve(pos);
  if ($pos.parent.childCount === 1 && /List$/.test($pos.parent.type.name)) {
    from = $pos.before();
    to = $pos.after();
  }
  const tr = state.tr;
  if (from === 0 && to === state.doc.content.size) {
    tr.replaceWith(from, to, state.schema.nodes.paragraph.create());
  } else {
    tr.delete(from, to);
  }
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size)), -1));
  return dispatch(editor, tr);
}

/** Adds an empty line after a block. In a list, it goes after the whole list. */
export function addLineBelow(editor: Editor, pos: number): boolean {
  const { state } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  let after = pos + node.nodeSize;
  let $after = state.doc.resolve(after);
  while ($after.depth > 0 && !$after.parent.type.contentMatch.matchType(state.schema.nodes.paragraph)) {
    after = $after.after();
    $after = state.doc.resolve(after);
  }
  const tr = state.tr.insert(after, state.schema.nodes.paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, after + 1));
  return dispatch(editor, tr);
}

export function setAttributes(
  editor: Editor,
  pos: number,
  attributes: Record<string, unknown>,
): boolean {
  const { state } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  const tr = state.tr;
  for (const [name, value] of Object.entries(attributes)) tr.setNodeAttribute(pos, name, value);
  if (state.selection instanceof NodeSelection && state.selection.from === pos) {
    tr.setSelection(NodeSelection.create(tr.doc, pos));
  }
  editor.view.dispatch(tr);
  return true;
}

/**
 * Puts a block at the cursor: instead of the line if it is empty, otherwise after it. There is
 * always a line after it to keep writing on. The cursor goes inside the new block if it can.
 */
export function insertBlock(editor: Editor, node: ProseMirrorNode): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  let depth = $from.depth;
  // Out of anything that cannot contain the new block, such as the first line of a list item.
  while (depth > 0) {
    const index = $from.index(depth - 1);
    const parent = $from.node(depth - 1);
    if (parent.canReplaceWith(index + 1, index + 1, node.type)) break;
    depth -= 1;
  }
  const tr = state.tr;
  let pos = 0;
  if (depth === 0) {
    pos = state.selection.to;
    tr.insert(pos, node);
  } else {
    const line = $from.node(depth);
    const parent = $from.node(depth - 1);
    const index = $from.index(depth - 1);
    const isEmptyLine = line.type.name === "paragraph" && line.content.size === 0;
    if (isEmptyLine && parent.canReplaceWith(index, index + 1, node.type)) {
      pos = $from.before(depth);
      tr.replaceWith(pos, pos + line.nodeSize, node);
    } else {
      pos = $from.after(depth);
      tr.insert(pos, node);
    }
  }
  const after = pos + node.nodeSize;
  const $after = tr.doc.resolve(after);
  if (
    !$after.nodeAfter &&
    $after.parent.canReplaceWith($after.index(), $after.index(), state.schema.nodes.paragraph)
  ) {
    tr.insert(after, state.schema.nodes.paragraph.create());
  }
  tr.setSelection(
    node.isAtom || node.isLeaf
      ? Selection.near(tr.doc.resolve(after))
      : Selection.near(tr.doc.resolve(pos + 1)),
  );
  editor.view.focus();
  return dispatch(editor, tr);
}

/** Changes the indentation of the selected lines. */
export function changeIndent(editor: Editor, change: -1 | 1): boolean {
  const { state } = editor;
  const tr = state.tr;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node, pos) => {
    if (!("indent" in node.attrs)) return;
    const before = Number(node.attrs.indent) || 0;
    const after = Math.min(Math.max(before + change, 0), MAX_INDENT);
    if (after !== before) tr.setNodeAttribute(pos, "indent", after || null);
  });
  if (!tr.docChanged) return false;
  editor.view.dispatch(tr);
  return true;
}

/** Puts the selected blocks inside a new one. */
export function wrapSelection(
  editor: Editor,
  type: "toggle" | "banner",
  attributes: Record<string, unknown> | null = null,
): boolean {
  const { state } = editor;
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (parent) => parent.type.contentMatch.matchType(state.schema.nodes[type]) !== null);
  if (!range) return false;
  return dispatch(editor, state.tr.wrap(range, [{ type: state.schema.nodes[type], attrs: attributes }]));
}

/** Takes the blocks out of a toggle, banner or quote. */
export function unwrapBlock(editor: Editor, pos: number): boolean {
  const { state } = editor;
  const node = state.doc.nodeAt(pos);
  if (!node || !["toggle", "banner", "blockquote"].includes(node.type.name)) return false;
  const tr = state.tr.replaceWith(pos, pos + node.nodeSize, node.content);
  tr.setSelection(Selection.near(tr.doc.resolve(pos + 1)));
  return dispatch(editor, tr);
}

// Layout columns

export function canInsertLayout(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if (["columnLayout", "table"].includes($from.node(depth).type.name)) return false;
  }
  return true;
}

export function insertLayout(editor: Editor, count: number): boolean {
  const { state } = editor;
  if (!canInsertLayout(state)) return false;
  const { columnLayout, column, paragraph } = state.schema.nodes;
  const columns = Array.from({ length: Math.min(Math.max(count, 2), MAX_COLUMNS) }, () =>
    column.create(null, paragraph.create()),
  );
  return insertBlock(editor, columnLayout.create(null, columns));
}

interface ColumnPlace {
  layout: Found;
  index: number;
  column: ProseMirrorNode;
}

export function columnPlace(doc: ProseMirrorNode, pos: number): ColumnPlace | null {
  const column = doc.nodeAt(pos);
  const $pos = doc.resolve(pos);
  if (column?.type.name !== "column" || $pos.parent.type.name !== "columnLayout") return null;
  return { layout: { pos: $pos.before(), node: $pos.parent }, index: $pos.index(), column };
}

export function insertColumn(editor: Editor, pos: number, side: "before" | "after"): boolean {
  const { state } = editor;
  const place = columnPlace(state.doc, pos);
  if (!place || place.layout.node.childCount >= MAX_COLUMNS) return false;
  const { column, paragraph } = state.schema.nodes;
  // As wide as the average, so one resized column does not decide the new one's width.
  const shares = place.layout.node.children.map((child) => columnShare(child.attrs.width));
  const resized = place.layout.node.children.some((child) => child.attrs.width !== null);
  const average = shares.reduce((sum, share) => sum + share, 0) / shares.length;
  const added = column.create(
    { width: resized ? Number(average.toFixed(3)) : null },
    paragraph.create(),
  );
  const at = side === "before" ? pos : pos + place.column.nodeSize;
  const tr = state.tr.insert(at, added);
  tr.setSelection(TextSelection.create(tr.doc, at + 2));
  editor.view.focus();
  return dispatch(editor, tr);
}

/** Removes a column and what is in it. With only one left, the layout is removed around it. */
export function removeColumn(editor: Editor, pos: number): boolean {
  const { state } = editor;
  const place = columnPlace(state.doc, pos);
  if (!place) return false;
  const { layout, index } = place;
  if (layout.node.childCount > 2) {
    const tr = state.tr.delete(pos, pos + place.column.nodeSize);
    tr.setSelection(Selection.near(tr.doc.resolve(pos), -1));
    return dispatch(editor, tr);
  }
  const kept = layout.node.maybeChild(1 - index);
  const content = kept?.childCount
    ? kept.content
    : Fragment.from(state.schema.nodes.paragraph.create());
  const tr = state.tr.replaceWith(layout.pos, layout.pos + layout.node.nodeSize, content);
  tr.setSelection(Selection.near(tr.doc.resolve(layout.pos + 1)));
  return dispatch(editor, tr);
}

/** Sets every column's share of the width, in order. Null is an equal share. */
export function setColumnWidths(
  editor: Editor,
  layoutPos: number,
  widths: (number | null)[],
): boolean {
  const { state } = editor;
  const layout = state.doc.nodeAt(layoutPos);
  if (layout?.type.name !== "columnLayout" || layout.childCount !== widths.length) return false;
  const tr = state.tr;
  layout.forEach((column, offset, index) => {
    const width = widths[index];
    const rounded = width === null ? null : Number(width.toFixed(3));
    if (column.attrs.width !== rounded) {
      tr.setNodeAttribute(layoutPos + 1 + offset, "width", rounded);
    }
  });
  if (tr.docChanged) editor.view.dispatch(tr);
  return true;
}

export function resetColumnWidths(editor: Editor, layoutPos: number): boolean {
  const layout = editor.state.doc.nodeAt(layoutPos);
  return layout !== null && setColumnWidths(editor, layoutPos, layout.children.map(() => null));
}

const MIN_SHARE = 0.08;

/**
 * Moves the edge between two columns, by a part of the layout's whole width. The columns on both
 * sides of it share the change, and none gets too narrow.
 */
export function moveColumnEdge(shares: number[], left: number, change: number): number[] {
  const total = shares.reduce((sum, share) => sum + share, 0);
  // Out of the number of columns, so an average column is 1.
  const widths = shares.map((share) => (share / total) * shares.length);
  const pair = widths[left] + widths[left + 1];
  const smallest = Math.min(MIN_SHARE * shares.length, pair / 2);
  const next = Math.min(
    Math.max(widths[left] + change * shares.length, smallest),
    pair - smallest,
  );
  widths[left] = next;
  widths[left + 1] = pair - next;
  return widths;
}

/** Makes a column a little wider or narrower, without dragging. */
export function adjustColumn(editor: Editor, pos: number, change: -1 | 1): boolean {
  const place = columnPlace(editor.state.doc, pos);
  if (!place || place.layout.node.childCount < 2) return false;
  const shares = place.layout.node.children.map((child) => columnShare(child.attrs.width));
  const isLast = place.index === shares.length - 1;
  const widths = moveColumnEdge(
    shares,
    isLast ? place.index - 1 : place.index,
    (isLast ? -change : change) * 0.05,
  );
  return setColumnWidths(editor, place.layout.pos, widths);
}

// Tables

export interface CellPlace {
  table: Found;
  /** Where the cell is, and how many rows and columns it covers. */
  cellPos: number;
  cell: ProseMirrorNode;
  row: number;
  column: number;
  rows: number;
  columns: number;
}

export function cellPlace(doc: ProseMirrorNode, pos: number): CellPlace | null {
  const $cell = cellAround(doc.resolve(Math.min(pos, doc.content.size)));
  if (!$cell?.nodeAfter) return null;
  const table: Found = { pos: $cell.before(-1), node: $cell.node(-1) };
  const map = TableMap.get(table.node);
  const rect = map.findCell($cell.pos - table.pos - 1);
  return {
    table,
    cellPos: $cell.pos,
    cell: $cell.nodeAfter,
    row: rect.top,
    column: rect.left,
    rows: map.height,
    columns: map.width,
  };
}

export function selectTablePart(
  editor: Editor,
  cellPos: number,
  part: "row" | "column" | "cell",
): void {
  const { state } = editor;
  const $cell = state.doc.resolve(cellPos);
  const selection =
    part === "row"
      ? CellSelection.rowSelection($cell)
      : part === "column"
        ? CellSelection.colSelection($cell)
        : new CellSelection($cell);
  editor.view.dispatch(state.tr.setSelection(selection as unknown as Selection));
}

export function runCommand(editor: Editor, command: Command): boolean {
  editor.view.focus();
  return command(editor.state, editor.view.dispatch, editor.view);
}

/** Moves a row or column by one place. Returns false if merged cells are in the way. */
export function moveTablePart(
  editor: Editor,
  cellPos: number,
  part: "row" | "column",
  direction: -1 | 1,
): boolean {
  const place = cellPlace(editor.state.doc, cellPos + 1);
  if (!place) return false;
  const from = part === "row" ? place.row : place.column;
  const to = from + direction;
  if (to < 0 || to >= (part === "row" ? place.rows : place.columns)) return false;
  const move = part === "row" ? moveTableRow : moveTableColumn;
  return runCommand(editor, move({ from, to, pos: cellPos + 1 }));
}

/** Calls `change` for each column's width in pixels, where null is automatic. */
function changeTableWidths(
  editor: Editor,
  tablePos: number,
  change: (width: number | null, column: number) => number | null,
): boolean {
  const { state } = editor;
  const table = state.doc.nodeAt(tablePos);
  if (table?.type.name !== "table") return false;
  const map = TableMap.get(table);
  const tr = state.tr;
  for (const cellPos of new Set(map.map)) {
    const cell = table.nodeAt(cellPos);
    if (!cell) continue;
    const { left } = map.findCell(cellPos);
    const before = (cell.attrs.colwidth as number[] | null) ?? null;
    const widths = Array.from({ length: cell.attrs.colspan as number }, (_, index) =>
      change(before?.[index] || null, left + index),
    );
    // A cell over several columns stores 0 for automatic ones.
    const after = widths.some((width) => width !== null) ? widths.map((width) => width ?? 0) : null;
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      tr.setNodeAttribute(tablePos + 1 + cellPos, "colwidth", after);
    }
  }
  if (tr.docChanged) editor.view.dispatch(tr);
  return true;
}

/** Spreads the columns evenly over the width that is available. */
export function fitTable(editor: Editor, tablePos: number): boolean {
  return changeTableWidths(editor, tablePos, () => null);
}

export function adjustTableColumn(
  editor: Editor,
  cellPos: number,
  currentWidth: number,
  change: -1 | 1,
): boolean {
  const place = cellPlace(editor.state.doc, cellPos + 1);
  if (!place) return false;
  const width = Math.max(80, Math.round(currentWidth + change * 40));
  return changeTableWidths(editor, place.table.pos, (before, column) =>
    column === place.column ? width : before,
  );
}

export function sizeOfTable(table: ProseMirrorNode): { rows: number; columns: number } {
  const map = TableMap.get(table);
  return { rows: map.height, columns: map.width };
}
