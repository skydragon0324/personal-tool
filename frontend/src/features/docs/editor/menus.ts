import type { Editor } from "@tiptap/core";
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  CellSelection,
  deleteColumn,
  deleteRow,
  mergeCells,
  setCellAttr,
  splitCell,
  TableMap,
  toggleHeaderColumn,
  toggleHeaderRow,
} from "@tiptap/pm/tables";
import { TextSelection, type Command, type Selection } from "@tiptap/pm/state";

import { colorName, t } from "@/i18n";

import { ACCENTS, BACKGROUNDS, COLOR_NAMES, type ColorName } from "./colors";
import {
  addLineBelow,
  adjustColumn,
  adjustTableColumn,
  blockAt,
  canMove,
  cellPlace,
  changeIndent,
  closest,
  columnPlace,
  deleteBlock,
  duplicateBlock,
  fitTable,
  insertColumn,
  moveBlock,
  moveTablePart,
  removeColumn,
  resetColumnWidths,
  runCommand,
  selectTablePart,
  setAttributes,
  unwrapBlock,
  wrapSelection,
  type CellPlace,
  type Found,
} from "./doc-commands";
import { MAX_COLUMNS } from "./doc-schema";
import { BLOCK_ICONS, iconName, type BlockIcon } from "./icons";

// What can be done with a block, layout column, or part of a table. The same menus open from the
// handles and the keyboard.

export interface MenuItem {
  id: string;
  label: string;
  run?: () => unknown;
  /** Opens another list instead of doing something. */
  items?: MenuEntry[];
  disabled?: boolean;
  danger?: boolean;
  /** For choices: whether this is the current one. */
  checked?: boolean;
  swatch?: string;
  icon?: BlockIcon;
}

export type MenuEntry = MenuItem | "divider";

/** What needs more than the editor. */
export interface BlockActions {
  makeSynced: (block: Found) => void;
  copySynced: (block: Found) => void;
  unlinkSynced: (block: Found) => void;
}

/** Leaves out dividers with nothing on one side. */
function tidy(entries: (MenuEntry | false | null)[]): MenuEntry[] {
  const kept = entries.filter((entry): entry is MenuEntry => Boolean(entry));
  return kept.filter((entry, index) => {
    if (entry !== "divider") return true;
    const next = kept[index + 1];
    return index > 0 && next !== undefined && next !== "divider";
  });
}

function colorItems(
  palette: Record<ColorName, string>,
  current: unknown,
  choose: (color: string | null) => unknown,
): MenuItem[] {
  return [
    {
      id: "none",
      label: t("docEditor.noColor"),
      checked: !current,
      run: () => choose(null),
    },
    ...COLOR_NAMES.map((name) => ({
      id: name,
      label: colorName(name),
      swatch: palette[name],
      checked: current === palette[name],
      run: () => choose(palette[name]),
    })),
  ];
}

function iconItems(current: unknown, choose: (icon: BlockIcon | null) => unknown): MenuItem[] {
  return [
    {
      id: "none",
      label: t("docEditor.noIcon"),
      checked: !current,
      run: () => choose(null),
    },
    ...BLOCK_ICONS.map((icon) => ({
      id: icon,
      label: iconName(icon),
      icon,
      checked: current === icon,
      run: () => choose(icon),
    })),
  ];
}

// Turning text into something else

export interface TextStyleChoice {
  id: string;
  label: string;
  keywords: string;
  isActive: boolean;
  run: () => unknown;
}

/** The kinds of text the line at the cursor can be. */
export function textStyles(editor: Editor): TextStyleChoice[] {
  // First back to plain text, so it also works from inside a list or quote.
  const chain = () => editor.chain().focus();
  const inWrapper = (name: string) => editor.isActive(name);
  const inList =
    editor.isActive("bulletList") || editor.isActive("orderedList") || editor.isActive("taskList");
  const heading = (level: 1 | 2 | 3 | 4): TextStyleChoice => ({
    id: `heading${level}`,
    label: t("docEditor.heading", { level }),
    keywords: `h${level} title heading`,
    isActive: editor.isActive("heading", { level }),
    run: () => chain().setHeading({ level }).run(),
  });
  return [
    {
      id: "text",
      label: t("docEditor.text"),
      keywords: "paragraph plain text",
      isActive: editor.isActive("paragraph") && !inList && !inWrapper("blockquote"),
      run: () => {
        if (inList || inWrapper("blockquote")) return chain().clearNodes().run();
        return chain().setParagraph().run();
      },
    },
    heading(1),
    heading(2),
    heading(3),
    heading(4),
    {
      id: "bulletList",
      label: t("docEditor.bulletList"),
      keywords: "bulleted unordered list ul",
      isActive: editor.isActive("bulletList"),
      run: () => chain().toggleBulletList().run(),
    },
    {
      id: "orderedList",
      label: t("docEditor.orderedList"),
      keywords: "numbered ordered list ol",
      isActive: editor.isActive("orderedList"),
      run: () => chain().toggleOrderedList().run(),
    },
    {
      id: "taskList",
      label: t("docEditor.checklist"),
      keywords: "checklist todo checkbox list",
      isActive: editor.isActive("taskList"),
      run: () => chain().toggleTaskList().run(),
    },
    {
      id: "toggle",
      label: t("docEditor.toggle"),
      keywords: "toggle collapse collapsible details list",
      isActive: inWrapper("toggle"),
      run: () => wrapSelection(editor, "toggle"),
    },
    {
      id: "blockquote",
      label: t("docEditor.quote"),
      keywords: "quote blockquote",
      isActive: inWrapper("blockquote"),
      run: () => chain().toggleBlockquote().run(),
    },
    {
      id: "pullQuote",
      label: t("docEditor.pullQuote"),
      keywords: "pull quote highlight",
      isActive: editor.isActive("pullQuote"),
      run: () => chain().setNode("pullQuote").run(),
    },
    {
      id: "banner",
      label: t("docEditor.banner"),
      keywords: "banner callout info note warning",
      isActive: inWrapper("banner"),
      run: () => wrapSelection(editor, "banner", { color: ACCENTS.blue, icon: "info" }),
    },
    {
      id: "codeBlock",
      label: t("docEditor.codeBlock"),
      keywords: "code block pre",
      isActive: editor.isActive("codeBlock"),
      run: () => chain().toggleCodeBlock().run(),
    },
  ];
}

// Layout columns

function layoutAlignItems(editor: Editor, layout: Found): MenuItem[] {
  return (["top", "center", "bottom"] as const).map((align) => ({
    id: align,
    label: {
      top: t("docEditor.alignTop"),
      center: t("docEditor.alignMiddle"),
      bottom: t("docEditor.alignBottom"),
    }[align],
    checked: layout.node.attrs.align === align,
    run: () => setAttributes(editor, layout.pos, { align }),
  }));
}

export function layoutColumnMenu(editor: Editor, pos: number): MenuEntry[] {
  const place = columnPlace(editor.state.doc, pos);
  if (!place) return [];
  const { layout, column, index } = place;
  const full = layout.node.childCount >= MAX_COLUMNS;
  return tidy([
    {
      id: "insertLeft",
      label: t("docEditor.columnLeft"),
      disabled: full,
      run: () => insertColumn(editor, pos, "before"),
    },
    {
      id: "insertRight",
      label: t("docEditor.columnRight"),
      disabled: full,
      run: () => insertColumn(editor, pos, "after"),
    },
    {
      id: "moveLeft",
      label: t("docEditor.moveLeft"),
      disabled: index === 0,
      run: () => moveBlock(editor, pos, -1),
    },
    {
      id: "moveRight",
      label: t("docEditor.moveRight"),
      disabled: index === layout.node.childCount - 1,
      run: () => moveBlock(editor, pos, 1),
    },
    "divider",
    { id: "wider", label: t("docEditor.wider"), run: () => adjustColumn(editor, pos, 1) },
    { id: "narrower", label: t("docEditor.narrower"), run: () => adjustColumn(editor, pos, -1) },
    {
      id: "resetWidths",
      label: t("docEditor.resetWidths"),
      run: () => resetColumnWidths(editor, layout.pos),
    },
    "divider",
    {
      id: "background",
      label: t("docEditor.background"),
      items: colorItems(BACKGROUNDS, column.attrs.background, (background) =>
        setAttributes(editor, pos, { background }),
      ),
    },
    {
      id: "verticalAlign",
      label: t("docEditor.verticalAlign"),
      items: layoutAlignItems(editor, layout),
    },
    "divider",
    {
      id: "deleteColumn",
      label: t("docEditor.deleteColumn"),
      danger: true,
      run: () => removeColumn(editor, pos),
    },
  ]);
}

function layoutItems(editor: Editor, layout: Found): MenuEntry[] {
  const last = layout.node.lastChild;
  return [
    {
      id: "addColumn",
      label: t("docEditor.addColumn"),
      disabled: !last || layout.node.childCount >= MAX_COLUMNS,
      run: () =>
        last &&
        insertColumn(editor, layout.pos + layout.node.nodeSize - 1 - last.nodeSize, "after"),
    },
    {
      id: "verticalAlign",
      label: t("docEditor.verticalAlign"),
      items: layoutAlignItems(editor, layout),
    },
    {
      id: "resetWidths",
      label: t("docEditor.resetWidths"),
      run: () => resetColumnWidths(editor, layout.pos),
    },
  ];
}

// Tables

/** Selects part of the table and then changes it. */
function onTable(
  editor: Editor,
  place: CellPlace,
  part: "row" | "column" | "cell",
  command: Command,
): () => boolean {
  return () => {
    // Several cells may be selected already. Then the cell menu changes all of them.
    if (part !== "cell" || !selectedCells(editor, place.cellPos)) {
      selectTablePart(editor, place.cellPos, part);
    }
    return runCommand(editor, command);
  };
}

/** How many cells are selected, if this is one of them. */
function selectedCells(editor: Editor, cellPos: number): number {
  const selection: unknown = editor.state.selection;
  if (!(selection instanceof CellSelection)) return 0;
  const positions: number[] = [];
  selection.forEachCell((_cell, pos) => positions.push(pos));
  return positions.includes(cellPos) ? positions.length : 0;
}

function lookItems(
  editor: Editor,
  place: CellPlace,
  part: "row" | "column" | "cell",
): MenuItem[] {
  const set = (name: string, value: unknown) =>
    onTable(editor, place, part, setCellAttr(name, value));
  const { attrs } = place.cell;
  return [
    {
      id: "background",
      label: t("docEditor.background"),
      items: colorItems(BACKGROUNDS, attrs.backgroundColor, (color) =>
        set("backgroundColor", color)(),
      ),
    },
    {
      id: "align",
      label: t("docEditor.align"),
      items: (["left", "center", "right"] as const).map((align) => ({
        id: align,
        label: {
          left: t("docEditor.alignLeft"),
          center: t("docEditor.alignCenter"),
          right: t("docEditor.alignRight"),
        }[align],
        checked: (attrs.cellAlign ?? "left") === align,
        run: set("cellAlign", align === "left" ? null : align),
      })),
    },
    {
      id: "verticalAlign",
      label: t("docEditor.verticalAlign"),
      items: (["top", "middle", "bottom"] as const).map((align) => ({
        id: align,
        label: {
          top: t("docEditor.alignTop"),
          middle: t("docEditor.alignMiddle"),
          bottom: t("docEditor.alignBottom"),
        }[align],
        checked: (attrs.verticalAlign ?? "top") === align,
        run: set("verticalAlign", align === "top" ? null : align),
      })),
    },
  ];
}

export function tableRowMenu(editor: Editor, cellPos: number): MenuEntry[] {
  const place = cellPlace(editor.state.doc, cellPos + 1);
  if (!place) return [];
  return [
    {
      id: "rowAbove",
      label: t("docEditor.rowAbove"),
      run: onTable(editor, place, "cell", addRowBefore),
    },
    {
      id: "rowBelow",
      label: t("docEditor.rowBelow"),
      run: onTable(editor, place, "cell", addRowAfter),
    },
    {
      id: "moveUp",
      label: t("docs.moveUp"),
      disabled: place.row === 0,
      run: () => moveTablePart(editor, cellPos, "row", -1),
    },
    {
      id: "moveDown",
      label: t("docs.moveDown"),
      disabled: place.row >= place.rows - 1,
      run: () => moveTablePart(editor, cellPos, "row", 1),
    },
    "divider",
    ...lookItems(editor, place, "row"),
    "divider",
    {
      id: "deleteRow",
      label: t("docEditor.deleteRow"),
      danger: true,
      run:
        place.rows === 1
          ? () => deleteBlock(editor, place.table.pos)
          : onTable(editor, place, "cell", deleteRow),
    },
  ];
}

export function tableColumnMenu(
  editor: Editor,
  cellPos: number,
  currentWidth: number,
): MenuEntry[] {
  const place = cellPlace(editor.state.doc, cellPos + 1);
  if (!place) return [];
  return [
    {
      id: "columnLeft",
      label: t("docEditor.columnLeft"),
      run: onTable(editor, place, "cell", addColumnBefore),
    },
    {
      id: "columnRight",
      label: t("docEditor.columnRight"),
      run: onTable(editor, place, "cell", addColumnAfter),
    },
    {
      id: "moveLeft",
      label: t("docEditor.moveLeft"),
      disabled: place.column === 0,
      run: () => moveTablePart(editor, cellPos, "column", -1),
    },
    {
      id: "moveRight",
      label: t("docEditor.moveRight"),
      disabled: place.column >= place.columns - 1,
      run: () => moveTablePart(editor, cellPos, "column", 1),
    },
    "divider",
    {
      id: "wider",
      label: t("docEditor.wider"),
      run: () => adjustTableColumn(editor, cellPos, currentWidth, 1),
    },
    {
      id: "narrower",
      label: t("docEditor.narrower"),
      run: () => adjustTableColumn(editor, cellPos, currentWidth, -1),
    },
    "divider",
    ...lookItems(editor, place, "column"),
    "divider",
    {
      id: "deleteColumn",
      label: t("docEditor.deleteColumn"),
      danger: true,
      run:
        place.columns === 1
          ? () => deleteBlock(editor, place.table.pos)
          : onTable(editor, place, "cell", deleteColumn),
    },
  ];
}

/** Merges a cell with the one next to it. Cells can also be selected with the mouse or Shift and
 * the arrow keys, but not on touch screens. */
function mergeWith(editor: Editor, place: CellPlace, direction: "right" | "below") {
  const { table, cellPos, cell } = place;
  const map = TableMap.get(table.node);
  const start = table.pos + 1;
  const rect = map.findCell(cellPos - start);
  const row = direction === "below" ? rect.bottom : rect.top;
  const column = direction === "right" ? rect.right : rect.left;
  if (row >= map.height || column >= map.width || !cell) return null;
  const otherPos = start + map.map[row * map.width + column];
  return () => {
    const { state } = editor;
    const selection: unknown = CellSelection.create(state.doc, cellPos, otherPos);
    editor.view.dispatch(state.tr.setSelection(selection as Selection));
    return runCommand(editor, mergeCells);
  };
}

export function tableCellMenu(editor: Editor, cellPos: number): MenuEntry[] {
  const place = cellPlace(editor.state.doc, cellPos + 1);
  if (!place) return [];
  const several = selectedCells(editor, cellPos) > 1;
  const right = mergeWith(editor, place, "right");
  const below = mergeWith(editor, place, "below");
  const isMerged = place.cell.attrs.colspan > 1 || place.cell.attrs.rowspan > 1;
  return tidy([
    ...lookItems(editor, place, "cell"),
    "divider",
    several && {
      id: "merge",
      label: t("docEditor.mergeCells"),
      disabled: !mergeCells(editor.state),
      run: () => runCommand(editor, mergeCells),
    },
    !several && right && { id: "mergeRight", label: t("docEditor.mergeRight"), run: right },
    !several && below && { id: "mergeBelow", label: t("docEditor.mergeBelow"), run: below },
    !several &&
      isMerged && {
        id: "split",
        label: t("docEditor.splitCell"),
        run: onTable(editor, place, "cell", splitCell),
      },
  ]);
}

function tableItems(editor: Editor, table: Found, cursor: number): MenuEntry[] {
  const inside = cellPlace(editor.state.doc, cursor);
  // With the whole table selected, use its first cell.
  const place =
    inside?.table.pos === table.pos ? inside : cellPlace(editor.state.doc, table.pos + 3);
  if (!place) return [];
  const { cellPos } = place;
  const dom = editor.view.nodeDOM(cellPos);
  const width = dom instanceof HTMLElement ? dom.getBoundingClientRect().width : 120;
  return [
    { id: "row", label: t("docEditor.row"), items: tableRowMenu(editor, cellPos) },
    {
      id: "column",
      label: t("docEditor.column"),
      items: tableColumnMenu(editor, cellPos, width),
    },
    { id: "cell", label: t("docEditor.cell"), items: tableCellMenu(editor, cellPos) },
    {
      id: "fit",
      label: t("docEditor.fitWidth"),
      run: () => fitTable(editor, table.pos),
    },
    {
      id: "headerRow",
      label: t("docEditor.headerRow"),
      run: onTable(editor, place, "cell", toggleHeaderRow),
    },
    {
      id: "headerColumn",
      label: t("docEditor.headerColumn"),
      run: onTable(editor, place, "cell", toggleHeaderColumn),
    },
  ];
}

// Blocks

/** The menu for the block at `pos`. `cursor` is the place in it that is pointed at. */
export function blockMenu(
  editor: Editor,
  pos: number,
  cursor: number,
  actions: BlockActions,
  insideSyncedBlock: boolean,
): MenuEntry[] {
  const { doc } = editor.state;
  const node = doc.nodeAt(pos);
  if (!node) return [];
  const block: Found = { pos, node };
  const { name } = node.type;
  const column = name === "columnLayout" ? null : closest(doc, cursor, "column");
  const isListItem = name === "listItem" || name === "taskItem";
  const hasText = node.isTextblock || isListItem;
  /** Puts the cursor in the block first. It may only have been pointed at. */
  const inBlock = (run: () => unknown) => () => {
    const { state } = editor;
    const { selection } = state;
    if (selection.from <= pos || selection.to >= pos + node.nodeSize) {
      const start = TextSelection.near(state.doc.resolve(pos + 1));
      editor.view.dispatch(state.tr.setSelection(start));
    } else if (!selection.$from.parent.isTextblock) {
      editor.view.dispatch(
        state.tr.setSelection(TextSelection.near(state.doc.resolve(pos + 1))),
      );
    }
    return run();
  };

  return tidy([
    hasText && {
      id: "turnInto",
      label: t("docEditor.turnInto"),
      items: textStyles(editor).map(({ id, label, run }) => ({ id, label, run: inBlock(run) })),
    },
    name === "banner" && {
      id: "color",
      label: t("docEditor.color"),
      items: colorItems(ACCENTS, node.attrs.color, (color) => setAttributes(editor, pos, { color })),
    },
    (name === "banner" || name === "heading") && {
      id: "icon",
      label: t("docEditor.icon"),
      items: iconItems(node.attrs.icon, (icon) => setAttributes(editor, pos, { icon })),
    },
    ["toggle", "banner", "blockquote"].includes(name) && {
      id: "unwrap",
      label: t("docEditor.unwrap"),
      run: () => unwrapBlock(editor, pos),
    },
    "indent" in node.attrs && {
      id: "indent",
      label: t("docEditor.indent"),
      run: inBlock(() => changeIndent(editor, 1)),
    },
    "indent" in node.attrs && {
      id: "outdent",
      label: t("docEditor.outdent"),
      disabled: !node.attrs.indent,
      run: inBlock(() => changeIndent(editor, -1)),
    },
    isListItem && {
      id: "indent",
      label: t("docEditor.indent"),
      run: inBlock(() => editor.commands.sinkListItem(name)),
    },
    isListItem && {
      id: "outdent",
      label: t("docEditor.outdent"),
      run: inBlock(() => editor.commands.liftListItem(name)),
    },
    ...(name === "columnLayout" ? layoutItems(editor, block) : []),
    ...(name === "table" ? tableItems(editor, block, cursor) : []),
    column && {
      id: "layoutColumn",
      label: t("docEditor.column"),
      items: layoutColumnMenu(editor, column.pos),
    },
    "divider",
    {
      id: "moveUp",
      label: t("docs.moveUp"),
      disabled: !canMove(doc, pos, -1),
      run: () => moveBlock(editor, pos, -1),
    },
    {
      id: "moveDown",
      label: t("docs.moveDown"),
      disabled: !canMove(doc, pos, 1),
      run: () => moveBlock(editor, pos, 1),
    },
    { id: "duplicate", label: t("task.duplicate"), run: () => duplicateBlock(editor, pos) },
    { id: "addLine", label: t("docEditor.addLine"), run: () => addLineBelow(editor, pos) },
    "divider",
    name === "syncedBlock" && {
      id: "copySynced",
      label: t("docEditor.copySynced"),
      run: () => actions.copySynced(block),
    },
    name === "syncedBlock" && {
      id: "unlinkSynced",
      label: t("docEditor.unlinkSynced"),
      run: () => actions.unlinkSynced(block),
    },
    !insideSyncedBlock &&
      name !== "syncedBlock" &&
      !isListItem && {
        id: "makeSynced",
        label: t("docEditor.makeSynced"),
        run: () => actions.makeSynced(block),
      },
    "divider",
    {
      id: "delete",
      label: t("common.delete"),
      danger: true,
      run: () => deleteBlock(editor, pos),
    },
  ]);
}

/** What the handles are for, at a place in the text. */
export function handlesAt(editor: Editor, pos: number) {
  const { doc } = editor.state;
  const block = blockAt(doc, pos);
  const layout = block?.node.type.name === "columnLayout" ? null : closest(doc, pos, "columnLayout");
  return {
    block,
    layout,
    column: layout && closest(doc, pos, "column"),
    cell: block?.node.type.name === "table" ? cellPlace(doc, pos) : null,
  };
}
