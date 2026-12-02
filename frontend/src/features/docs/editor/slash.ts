import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";

import { isFromYjs } from "./positions";

/** The "/" that was typed, and the text after it. */
export interface SlashQuery {
  from: number;
  to: number;
  text: string;
}

interface SlashState {
  query: SlashQuery | null;
  /** Opened with the + button, so closing the menu also removes the "/". */
  fromButton: boolean;
}

const slashKey = new PluginKey<SlashState>("docSlash");
const CLOSED: SlashState = { query: null, fromButton: false };

function queryAt(state: EditorState): SlashQuery | null {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  // Anything that is not text counts as one character, as it does in positions.
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
  // Only at the start of a word, so dates, addresses and "and/or" do not open the menu.
  const match = /(?:^|[\s￼])\/([^\s/]{0,30})$/u.exec(before);
  if (!match) return null;
  return { from: $from.pos - match[1].length - 1, to: $from.pos, text: match[1] };
}

export function slashPlugin(
  /** Handles the keys for choosing from the menu. Returns true if it did. */
  onKey: (event: KeyboardEvent) => boolean,
): Plugin {
  return new Plugin<SlashState>({
    key: slashKey,
    state: {
      init: () => CLOSED,
      apply(transaction, value, _oldState, newState) {
        const meta = transaction.getMeta(slashKey) as "close" | "button" | undefined;
        if (meta === "close") return CLOSED;
        // Typing opens it. Moving the cursor next to an old "/" does not.
        const typed = transaction.docChanged && !isFromYjs(transaction);
        if (!value.query && !typed) return CLOSED;
        const query = queryAt(newState);
        // After closing the menu, more letters of the same word do not open it again.
        if (!query || (!value.query && query.text.length > 1)) return CLOSED;
        return { query, fromButton: meta === "button" || value.fromButton };
      },
    },
    props: {
      handleKeyDown(view, event) {
        return Boolean(slashKey.getState(view.state)?.query) && onKey(event);
      },
      handleDOMEvents: {
        blur(view) {
          // Give a click or touch on the menu time to arrive.
          setTimeout(() => {
            if (!view.isDestroyed && !view.hasFocus() && slashKey.getState(view.state)?.query) {
              view.dispatch(view.state.tr.setMeta(slashKey, "close"));
            }
          }, 300);
          return false;
        },
      },
    },
  });
}

export function slashQuery(state: EditorState): SlashQuery | null {
  return slashKey.getState(state)?.query ?? null;
}

/** Opens the menu at the cursor, as if "/" had been typed. */
export function openSlashMenu(editor: Editor): void {
  editor.view.focus();
  const { state } = editor;
  const before = state.doc.textBetween(
    Math.max(0, state.selection.from - 1),
    state.selection.from,
    " ",
    "￼",
  );
  const tr = state.tr.insertText(/^\s?$/.test(before) ? "/" : " /");
  editor.view.dispatch(tr.setMeta(slashKey, "button").scrollIntoView());
}

export function closeSlashMenu(editor: Editor): void {
  const value = slashKey.getState(editor.state);
  if (!value?.query) return;
  const tr = editor.state.tr.setMeta(slashKey, "close");
  if (value.fromButton && !value.query.text) tr.delete(value.query.from, value.query.to);
  editor.view.dispatch(tr);
}

/** Closes the menu and removes what was typed, ready to insert the chosen block. */
export function takeSlashQuery(editor: Editor): void {
  const query = slashQuery(editor.state);
  if (!query) return;
  editor.view.dispatch(
    editor.state.tr.delete(query.from, query.to).setMeta(slashKey, "close"),
  );
}
