import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type RefObject,
} from "react";

import { t } from "@/i18n";

import { selectBlock, selectTablePart } from "../editor/doc-commands";
import {
  blockMenu,
  handlesAt,
  layoutColumnMenu,
  tableCellMenu,
  tableColumnMenu,
  tableRowMenu,
  type BlockActions,
  type MenuEntry,
} from "../editor/menus";
import { findPosition, savePosition, type SavedPosition } from "../editor/positions";
import { openSlashMenu } from "../editor/slash";
import { ActionMenu } from "./action-menu";

type HandleName = "block" | "layout" | "column" | "row" | "tableColumn" | "cell";

const SIZE = 22;

/**
 * The buttons for the block, column or table cell that the mouse points at or, without a mouse, the
 * one with the cursor. They come after the text, so Escape and then Tab reaches them.
 */
export function BlockHandles({
  editor,
  shellRef,
  visible,
  actions,
  insideSyncedBlock,
  openRef,
}: {
  editor: Editor;
  /** The element around the editor, which the buttons are placed in. */
  shellRef: RefObject<HTMLDivElement | null>;
  /** The editor, or one of its menus, has the focus. The mouse also shows the buttons. */
  visible: boolean;
  actions: BlockActions;
  insideSyncedBlock: boolean;
  /** Set to a function that opens the menu of the block with the cursor. */
  openRef: { current: () => boolean };
}) {
  // Show the buttons in the right place after every change.
  useEditorState({ editor, selector: ({ transactionNumber }) => transactionNumber });
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const [hovered, setHovered] = useState<SavedPosition | null>(null);
  const [opened, setOpened] = useState<HandleName | null>(null);
  /** The place the open menu is for. The mouse must not change it. */
  const [target, setTarget] = useState<SavedPosition | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const openedRef = useRef(opened);
  openedRef.current = opened;

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    let frame = 0;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.buttons || openedRef.current) return;
      const { target: over } = event;
      if (over instanceof Node && layerRef.current?.contains(over)) return;
      // A synced block has its own editor, with its own buttons. Here, it is one block.
      if (over instanceof Element && over.closest(".doc-shell") !== shell) {
        let found: number | null = null;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "syncedBlock" && editor.view.nodeDOM(pos)?.contains(over)) {
            found = pos;
          }
          return found === null;
        });
        cancelAnimationFrame(frame);
        setHovered(found === null ? null : savePosition(editor.state, found));
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (editor.isDestroyed) return;
        const text = editor.view.dom.getBoundingClientRect();
        const style = getComputedStyle(editor.view.dom);
        // From the space beside the text too, because the buttons are there.
        const left = Math.min(
          Math.max(event.clientX, text.left + parseFloat(style.paddingLeft) + 4),
          text.right - parseFloat(style.paddingRight) - 4,
        );
        const found = editor.view.posAtCoords({ left, top: event.clientY });
        if (!found) return;
        const { doc } = editor.state;
        // For something without text, such as an image, use the thing itself.
        const inside = found.inside >= 0 ? doc.nodeAt(found.inside) : null;
        const place = inside?.isAtom ? found.inside : found.pos;
        // There is no block in the empty space below the text.
        setHovered(handlesAt(editor, place).block ? savePosition(editor.state, place) : null);
      });
    };
    const onLeave = () => {
      cancelAnimationFrame(frame);
      if (!openedRef.current) setHovered(null);
    };
    // Once someone types or moves the cursor, that is where they are.
    const onKey = () => setHovered(null);
    shell.addEventListener("pointermove", onMove);
    shell.addEventListener("pointerleave", onLeave);
    shell.addEventListener("keydown", onKey);
    const observer = new ResizeObserver(() => refresh());
    observer.observe(shell);
    observer.observe(editor.view.dom);
    return () => {
      cancelAnimationFrame(frame);
      shell.removeEventListener("pointermove", onMove);
      shell.removeEventListener("pointerleave", onLeave);
      shell.removeEventListener("keydown", onKey);
      observer.disconnect();
    };
  }, [editor, shellRef]);

  const shell = shellRef.current;
  const saved = opened ? target : hovered;
  const cursor = editor.state.selection.from;
  const pos = (saved === null ? null : findPosition(editor.state, saved)) ?? cursor;

  openRef.current = () => {
    if (!editor.isEditable) return false;
    setHovered(null);
    setTarget(savePosition(editor.state, cursor));
    setOpened("block");
    return true;
  };

  if (!shell || !editor.isEditable || (!visible && hovered === null && !opened)) return null;

  const origin = shell.getBoundingClientRect();
  const rectOf = (at: number): DOMRect | null => {
    const dom = editor.view.nodeDOM(at);
    return dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
  };
  const at = (left: number, top: number): CSSProperties => ({
    left: Math.max(0, left - origin.left),
    top: Math.max(0, top - origin.top),
  });
  const { block, layout, column, cell } = handlesAt(editor, pos);

  function change(name: HandleName, isOpen: boolean) {
    if (!isOpen) {
      setOpened((current) => (current === name ? null : current));
      return;
    }
    setTarget(savePosition(editor.state, pos));
    setOpened(name);
    if (name === "block" && block) selectBlock(editor, block.pos);
    if (name === "layout" && layout) selectBlock(editor, layout.pos);
    if (name === "row" && cell) selectTablePart(editor, cell.cellPos, "row");
    if (name === "tableColumn" && cell) selectTablePart(editor, cell.cellPos, "column");
  }

  function startDrag(event: DragEvent, blockPos: number) {
    selectBlock(editor, blockPos);
    const { view } = editor;
    const slice = view.state.selection.content();
    const { dom, text } = view.serializeForClipboard(slice);
    event.dataTransfer.clearData();
    event.dataTransfer.setData("text/html", dom.innerHTML);
    event.dataTransfer.setData("text/plain", text);
    event.dataTransfer.effectAllowed = "copyMove";
    const element = view.nodeDOM(blockPos);
    if (element instanceof Element) event.dataTransfer.setDragImage(element, 0, 0);
    // The editor then moves the block itself when it is dropped.
    view.dragging = { slice, move: true };
  }

  const handle = (
    name: HandleName,
    label: string,
    style: CSSProperties,
    entries: () => MenuEntry[],
    { symbol = "⋮⋮", dragPos }: { symbol?: string; dragPos?: number } = {},
  ) => (
    <ActionMenu
      key={name}
      opened={opened === name}
      onChange={(isOpen) => change(name, isOpen)}
      label={label}
      entries={entries}
      onClosed={() => editor.view.focus()}
    >
      <button
        type="button"
        className={`doc-handle doc-handle-${name}`}
        style={style}
        aria-label={label}
        title={label}
        draggable={dragPos !== undefined}
        onDragStart={(event) => dragPos !== undefined && startDrag(event, dragPos)}
        onDragEnd={() => {
          editor.view.dragging = null;
        }}
      >
        {symbol}
      </button>
    </ActionMenu>
  );

  const handles = [];
  const blockRect = block && rectOf(block.pos);
  if (block && blockRect) {
    const { node } = block;
    const isBlank = node.type.name === "paragraph" && node.content.size === 0;
    let middle = blockRect.top + Math.min(blockRect.height, 28) / 2;
    if (node.inlineContent) {
      const line = editor.view.coordsAtPos(block.pos + 1);
      middle = (line.top + line.bottom) / 2;
    }
    // Numbers and bullets are beside the item, not in it.
    const space = node.type.name === "listItem" ? 26 : 4;
    const style = at(blockRect.left - SIZE - space, middle - SIZE / 2);
    if (isBlank && opened !== "block") {
      handles.push(
        <button
          key="add"
          type="button"
          className="doc-handle doc-handle-add"
          style={style}
          aria-label={t("docEditor.addBlock")}
          title={t("docEditor.addBlock")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            editor.commands.setTextSelection(block.pos + 1);
            setHovered(null);
            openSlashMenu(editor);
          }}
        >
          +
        </button>,
      );
    } else {
      handles.push(
        handle(
          "block",
          t("docEditor.blockActions"),
          style,
          () => blockMenu(editor, block.pos, pos, actions, insideSyncedBlock),
          { dragPos: block.pos },
        ),
      );
    }
  }

  const layoutRect = layout && rectOf(layout.pos);
  if (layout && layoutRect) {
    handles.push(
      handle(
        "layout",
        t("docEditor.layoutActions"),
        at(layoutRect.left - SIZE - 4, layoutRect.top - 2),
        () => blockMenu(editor, layout.pos, layout.pos, actions, insideSyncedBlock),
        { dragPos: layout.pos },
      ),
    );
  }

  const columnRect = column && rectOf(column.pos);
  if (column && columnRect) {
    handles.push(
      handle(
        "column",
        t("docEditor.columnActions"),
        at(columnRect.left + columnRect.width / 2 - SIZE / 2, columnRect.top - SIZE / 2),
        () => layoutColumnMenu(editor, column.pos),
        { symbol: "⋯" },
      ),
    );
  }

  const cellRect = cell && rectOf(cell.cellPos);
  const tableDom = cell && editor.view.nodeDOM(cell.cellPos)?.parentElement?.closest("table");
  if (cell && cellRect && tableDom) {
    const table = tableDom.getBoundingClientRect();
    // A wide table scrolls sideways, so keep the buttons inside what can be seen of it.
    const visibleLeft = tableDom.parentElement?.getBoundingClientRect().left ?? table.left;
    const visibleRight = tableDom.parentElement?.getBoundingClientRect().right ?? table.right;
    const clamp = (left: number) =>
      Math.min(Math.max(left, visibleLeft - SIZE / 2), visibleRight - SIZE);
    handles.push(
      handle(
        "row",
        t("docEditor.rowActions"),
        at(
          clamp(table.left - SIZE / 2),
          cellRect.top + cellRect.height / 2 - SIZE / 2,
        ),
        () => tableRowMenu(editor, cell.cellPos),
        { symbol: "⋮" },
      ),
      handle(
        "tableColumn",
        t("docEditor.columnActions"),
        at(clamp(cellRect.left + cellRect.width / 2 - SIZE / 2), table.top - SIZE / 2),
        () => tableColumnMenu(editor, cell.cellPos, cellRect.width),
        { symbol: "⋯" },
      ),
      handle(
        "cell",
        t("docEditor.cellActions"),
        at(clamp(cellRect.right - SIZE - 2), cellRect.top + 2),
        () => tableCellMenu(editor, cell.cellPos),
        { symbol: "▾" },
      ),
    );
  }

  return (
    <div ref={layerRef} className="doc-handles">
      {handles}
    </div>
  );
}
