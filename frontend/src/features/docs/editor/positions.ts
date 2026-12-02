import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "y-prosemirror";
import * as Y from "yjs";

import { fromBase64, toBase64 } from "../utils/base64";

// Someone else's edit replaces the editor's whole content, so plain positions mean nothing after
// one. Yjs positions are tied to the text itself, so they follow it.
//
// Do not use these while a transaction from this editor is being applied: Yjs does not have its
// changes yet.

type Mapping = Parameters<typeof relativePositionToAbsolutePosition>[3];

interface SyncState {
  doc: Y.Doc;
  type: Y.XmlFragment;
  mapping: Mapping;
}

function syncState(state: EditorState): SyncState | null {
  const sync = ySyncPluginKey.getState(state) as
    | { doc: Y.Doc; type: Y.XmlFragment; binding: { mapping: Mapping } | null }
    | undefined;
  return sync?.binding ? { doc: sync.doc, type: sync.type, mapping: sync.binding.mapping } : null;
}

/** A place in the text, kept while the text changes. Only a number when nothing can change it. */
export type SavedPosition = Y.RelativePosition | number;

export function savePosition(state: EditorState, position: number): SavedPosition {
  const sync = syncState(state);
  if (!sync) return position;
  return absolutePositionToRelativePosition(
    position,
    sync.type,
    sync.mapping,
  ) as Y.RelativePosition;
}

export function findPosition(state: EditorState, saved: SavedPosition): number | null {
  if (typeof saved === "number") return saved <= state.doc.content.size ? saved : null;
  const sync = syncState(state);
  if (!sync) return null;
  try {
    const found = relativePositionToAbsolutePosition(sync.doc, sync.type, saved, sync.mapping);
    return found !== null && found >= 0 && found <= state.doc.content.size ? found : null;
  } catch {
    // The place was in something that has been deleted.
    return null;
  }
}

/** A block, kept while the page changes. */
export interface SavedBlock {
  position: SavedPosition;
  type: string;
}

export function saveBlock(state: EditorState, position: number): SavedBlock | null {
  const node = state.doc.nodeAt(position);
  return node ? { position: savePosition(state, position), type: node.type.name } : null;
}

/** Where the block is now. Null if it is gone. */
export function findBlock(
  state: EditorState,
  saved: SavedBlock,
): { pos: number; node: ProseMirrorNode } | null {
  const pos = findPosition(state, saved.position);
  const node = pos === null ? null : state.doc.nodeAt(pos);
  return pos !== null && node?.type.name === saved.type ? { pos, node } : null;
}

/** The change came from Yjs: someone else's edit, undo or redo, or the first load. */
export function isFromYjs(transaction: Transaction): boolean {
  const meta: unknown = transaction.getMeta(ySyncPluginKey);
  return typeof meta === "object" && meta !== null;
}

// Comments on a passage

export interface PassageAnchor {
  /** Where the passage starts and ends, as Yjs positions in base64. */
  start: string;
  end: string;
  /** The selected text. */
  text: string;
}

const MAX_ANCHOR_TEXT = 2000;

export function passageText(doc: ProseMirrorNode, from: number, to: number): string {
  return doc.textBetween(from, to, "\n").slice(0, MAX_ANCHOR_TEXT);
}

/** The range without anything before its first letter and after its last one. */
function trimToText(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): { from: number; to: number } | null {
  let start: number | null = null;
  let end = from;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return;
    start ??= Math.max(from, pos);
    end = Math.min(to, pos + node.nodeSize);
  });
  return start !== null && end > start ? { from: start, to: end } : null;
}

export function makeAnchor(state: EditorState, from: number, to: number): PassageAnchor | null {
  const range = trimToText(state.doc, from, to);
  if (!range) return null;
  const text = passageText(state.doc, range.from, range.to);
  const start = savePosition(state, range.from);
  // Tied to the last letter, so text typed right after the passage does not join it.
  const last = savePosition(state, range.to - 1);
  if (!text.trim() || typeof start === "number" || typeof last === "number") return null;
  const end = new Y.RelativePosition(last.type, last.tname, last.item, -1);
  return {
    start: toBase64(Y.encodeRelativePosition(start)),
    end: toBase64(Y.encodeRelativePosition(end)),
    text,
  };
}

/** The only place with exactly this text, across blocks too. Null if there are none, or several. */
function findOnlyMatch(doc: ProseMirrorNode, text: string): { from: number; to: number } | null {
  // The same text as `passageText` makes, with the position of each character.
  let all = "";
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && all) {
      all += "\n";
      positions.push(pos);
    }
    if (node.isText && node.text) {
      for (let index = 0; index < node.text.length; index += 1) positions.push(pos + index);
      all += node.text;
    }
  });
  const index = all.indexOf(text);
  if (index < 0 || all.indexOf(text, index + 1) >= 0) return null;
  return { from: positions[index], to: positions[index + text.length - 1] + 1 };
}

/** Where a comment's passage is now. Null if it was deleted. */
export function findAnchor(
  state: EditorState,
  anchor: PassageAnchor,
): { from: number; to: number } | null {
  try {
    const from = findPosition(state, Y.decodeRelativePosition(fromBase64(anchor.start)));
    const to = findPosition(state, Y.decodeRelativePosition(fromBase64(anchor.end)));
    if (from !== null && to !== null && from < to && passageText(state.doc, from, to).trim()) {
      return { from, to };
    }
  } catch {
    // Not a real position. Look for the text instead.
  }
  // The passage was moved, or restored from an older version: the same text, but new to Yjs.
  return findOnlyMatch(state.doc, anchor.text);
}
