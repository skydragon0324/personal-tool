import type { Editor, JSONContent } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";

import type { TiptapJSON } from "@/features/board/types";

import { findPosition, savePosition, type SavedPosition } from "./positions";

/** Selected text, kept while a task or page is made from it. Others can edit the page meanwhile. */
export interface SavedSelection {
  from: SavedPosition;
  to: SavedPosition;
  text: string;
}

function textBetween(doc: ProseMirrorNode, from: number, to: number): string {
  return doc.textBetween(from, to, "\n");
}

export function saveSelection(editor: Editor): SavedSelection | null {
  const { state } = editor;
  const { from, to } = state.selection;
  const text = textBetween(state.doc, from, to);
  if (!text.trim()) return null;
  return { from: savePosition(state, from), to: savePosition(state, to), text };
}

/** Where it is now. Null if any of its text has changed. */
export function findSelection(
  state: EditorState,
  saved: SavedSelection,
): { from: number; to: number } | null {
  const from = findPosition(state, saved.from);
  const to = findPosition(state, saved.to);
  if (from === null || to === null || from >= to) return null;
  return textBetween(state.doc, from, to) === saved.text ? { from, to } : null;
}

/**
 * Adds a link to a task or page at the cursor, or after the saved text. Where only plain text is
 * allowed, such as in code, the link gets its own line below.
 */
export function insertReference(
  editor: Editor,
  reference: JSONContent,
  saved: SavedSelection | null = null,
): void {
  const { state, schema } = editor;
  const range = saved && findSelection(state, saved);
  const position = saved
    ? (range?.to ?? findPosition(state, saved.to) ?? state.doc.content.size)
    : state.selection.to;
  const $position = state.doc.resolve(position);
  const type = schema.nodes[String(reference.type)];
  const fits =
    $position.parent.inlineContent && $position.parent.type.contentMatch.matchType(type) !== null;
  // If the text has changed, right after it could now be in the middle of something else.
  if (fits && (!saved || range)) {
    const space = { type: "text", text: " " };
    editor.chain().focus().insertContentAt(position, [space, reference, space]).run();
    return;
  }
  let after = position;
  for (let depth = $position.depth; depth > 0; depth -= 1) {
    after = $position.after(depth);
    if ($position.node(depth - 1).type.contentMatch.matchType(schema.nodes.paragraph)) break;
  }
  editor
    .chain()
    .focus()
    .insertContentAt(after, { type: "paragraph", content: [reference] })
    .run();
}

/** The selected text with its formatting, as the content of a page. */
export function selectionAsPage(editor: Editor): TiptapJSON {
  const { doc, selection } = editor.state;
  const { $from, $to } = selection;
  const depth = $from.sharedDepth($to.pos);
  const parent = $from.node(depth);
  const start = $from.start(depth);
  const content = parent.content.cut($from.pos - start, $to.pos - start);
  // Part of a list, for example, still needs the list around it.
  const { paragraph } = editor.schema.nodes;
  const blocks = parent.inlineContent
    ? Fragment.from(parent.type.spec.code ? parent.copy(content) : paragraph.create(null, content))
    : doc.type.validContent(content)
      ? content
      : Fragment.from(parent.copy(content));
  const page = doc.type.create(null, blocks);
  try {
    page.check();
    return page.toJSON() as TiptapJSON;
  } catch {
    // Such as some of the rows of a table. Keep the text.
    const lines = textBetween(doc, $from.pos, $to.pos).split("\n");
    return {
      type: "doc",
      content: lines.map((line) => ({
        type: "paragraph",
        ...(line ? { content: [{ type: "text", text: line }] } : {}),
      })),
    };
  }
}

/** Replaces the saved text with a link. If someone has changed the text, it only adds the link. */
export function replaceWithReference(
  editor: Editor,
  reference: JSONContent,
  saved: SavedSelection,
): void {
  const { state } = editor;
  const range = findSelection(state, saved);
  if (!range) {
    insertReference(editor, reference, saved);
    return;
  }
  const $from = state.doc.resolve(range.from);
  const $to = state.doc.resolve(range.to);
  if ($from.sameParent($to) && !$from.parent.type.spec.code) {
    editor.chain().focus().insertContentAt(range, reference).run();
    return;
  }
  // The text was in several blocks, so what is left of them stays, with the link in between.
  editor
    .chain()
    .focus()
    .deleteRange(range)
    .command(({ tr, dispatch }) => {
      const $at = tr.doc.resolve(tr.mapping.map(range.from));
      const node = editor.schema.nodeFromJSON(reference);
      if (!$at.parent.inlineContent || $at.parent.type.spec.code) return false;
      if (dispatch) tr.insert($at.pos, node);
      return true;
    })
    .run();
}
