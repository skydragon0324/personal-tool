import { Extension, type Editor, type Extensions } from "@tiptap/core";
import { NodeSelection, Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { blockViewsPlugin } from "./block-views";
import { collapsePlugin, isCollapsed, toggleCollapsed } from "./collapse";
import {
  changeIndent,
  closest,
  duplicateBlock,
  moveBlock,
  selectedBlock,
} from "./doc-commands";
import { passagesPlugin } from "./passages";
import { slashPlugin } from "./slash";
import { tableFromText, tableHtml } from "./table-data";

/** What the editor asks its React components to do. They can change between renders. */
export interface EditorHandlers {
  slashKey: (event: KeyboardEvent) => boolean;
  openBlockMenu: () => boolean;
  focusToolbar: () => boolean;
  comment: () => boolean;
  openThread: (id: string) => void;
}

export const NO_HANDLERS: EditorHandlers = {
  slashKey: () => false,
  openBlockMenu: () => false,
  focusToolbar: () => false,
  comment: () => false,
  openThread: () => undefined,
};

/** Opens a closed heading or toggle, so a new line below it is not hidden. */
function openBeforeEnter(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const { name } = $from.node(depth).type;
    if (name !== "heading" && !(name === "toggle" && $from.index(depth) === 0)) continue;
    const pos = $from.before(depth);
    if (isCollapsed(editor.state, pos)) toggleCollapsed(editor, pos);
  }
  // Then Enter does what it always does.
  return false;
}

/** Pastes tab or comma separated text as a table. */
function pasteTable(view: EditorView, event: ClipboardEvent): boolean {
  const { doc, selection } = view.state;
  const html = event.clipboardData?.getData("text/html") ?? "";
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (!text || selection.$from.parent.type.spec.code || /<table|data-pm-slice/i.test(html)) {
    return false;
  }
  // Commas are common in ordinary text, so only where a table is likely to be wanted.
  const allowCommas =
    selection.$from.parent.content.size === 0 || closest(doc, selection.from, "table") !== null;
  const rows = tableFromText(text, allowCommas);
  return rows !== null && view.pasteHTML(tableHtml(rows), event);
}

/**
 * Copies and cuts a selected block that has no text, such as a file or synced block. Browsers send
 * those events to the page instead of the editor, because there is no selected text in it.
 */
function copySelectedBlock(view: EditorView, event: ClipboardEvent): void {
  const { selection } = view.state;
  const isOutside = event.target instanceof Node && !view.dom.contains(event.target);
  if (!isOutside || !view.hasFocus() || !(selection instanceof NodeSelection)) return;
  const { dom, text } = view.serializeForClipboard(selection.content());
  event.preventDefault();
  event.clipboardData?.setData("text/html", dom.innerHTML);
  event.clipboardData?.setData("text/plain", text);
  if (event.type === "cut" && view.editable) view.dispatch(view.state.tr.deleteSelection());
}

const isActive = (editor: Editor, types: string[]) => types.some((type) => editor.isActive(type));

function changeIndentOrStay(editor: Editor, change: -1 | 1): boolean {
  if (!editor.isEditable || editor.isActive("codeBlock")) return false;
  // Lists and tables use Tab themselves. If they could not, Tab must still not leave the editor.
  if (isActive(editor, ["listItem", "taskItem", "table"])) return true;
  return changeIndent(editor, change);
}

/** Shortcuts, pasting tables, and the plugins for the menus, comments and closed blocks. */
export function docBehavior(handlers: { current: EditorHandlers }): Extensions {
  // Before everything else, because the "/" menu uses Enter, Tab and the arrow keys.
  const first = Extension.create({
    name: "docFirstKeys",
    priority: 900,
    addKeyboardShortcuts() {
      return { Enter: () => openBeforeEnter(this.editor) };
    },
    addProseMirrorPlugins() {
      return [slashPlugin((event) => handlers.current.slashKey(event))];
    },
  });

  const behavior = Extension.create({
    name: "docBehavior",
    // After lists and tables, which have their own use for Tab.
    priority: 50,

    addKeyboardShortcuts() {
      const { editor } = this;
      const onBlock = (change: (pos: number) => boolean) => () => {
        const block = editor.isEditable ? selectedBlock(editor.state) : null;
        return block !== null && change(block.pos);
      };
      return {
        "Mod-Shift-ArrowUp": onBlock((pos) => moveBlock(editor, pos, -1)),
        "Mod-Shift-ArrowDown": onBlock((pos) => moveBlock(editor, pos, 1)),
        "Mod-Shift-d": onBlock((pos) => duplicateBlock(editor, pos)),
        "Mod-/": () => handlers.current.openBlockMenu(),
        "Mod-Alt-m": () => handlers.current.comment(),
        "Alt-F10": () => handlers.current.focusToolbar(),
        Tab: () => changeIndentOrStay(editor, 1),
        "Shift-Tab": () => changeIndentOrStay(editor, -1),
      };
    },

    addProseMirrorPlugins() {
      const { editor } = this;
      let escaped = false;
      let pasting = false;
      return [
        blockViewsPlugin(editor),
        // Yjs must handle other people's edits before these two, so they come after it.
        collapsePlugin(),
        passagesPlugin((id) => handlers.current.openThread(id)),
        new Plugin({
          view(view) {
            const onCopy = (event: ClipboardEvent) => copySelectedBlock(view, event);
            document.addEventListener("copy", onCopy);
            document.addEventListener("cut", onCopy);
            return {
              destroy() {
                document.removeEventListener("copy", onCopy);
                document.removeEventListener("cut", onCopy);
              },
            };
          },
          props: {
            handleDOMEvents: {
              // Escape and then Tab leaves the editor, so the keyboard is never trapped in it.
              keydown(_view, event) {
                if (event.key === "Shift") return false;
                const leave = escaped && event.key === "Tab";
                escaped = event.key === "Escape";
                return leave;
              },
            },
            handlePaste(view, event) {
              // Pasting the table as HTML comes through here again.
              if (pasting || !editor.isEditable) return false;
              pasting = true;
              try {
                return pasteTable(view, event);
              } finally {
                pasting = false;
              }
            },
          },
        }),
      ];
    },
  });

  return [first, behavior];
}
