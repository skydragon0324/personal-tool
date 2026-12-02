import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { t } from "@/i18n";

import { closest } from "./doc-commands";
import { safeIcon, type BlockIcon } from "./icons";
import { findAnchor, isFromYjs, type PassageAnchor } from "./positions";

// Highlights the passages that comments are about. They are not part of the page: people who can
// comment but not edit must not change it.

export interface Passage {
  /** The comment thread. */
  id: string;
  anchor: PassageAnchor;
  active: boolean;
  /** Count it on its section. Not for resolved comments or one that is being written. */
  open: boolean;
}

/** The part of the page that a comment is in. */
export interface PassageSection {
  title: string;
  icon: BlockIcon | null;
}

interface PlacedPassage extends Passage {
  /** Null if the passage was deleted. */
  range: { from: number; to: number } | null;
}

const passagesKey = new PluginKey<PlacedPassage[]>("docPassages");

/** How many comments each section has, as a button that opens the first one. */
function countsIn(
  doc: ProseMirrorNode,
  passages: PlacedPassage[],
  onClick: (id: string) => void,
): Decoration[] {
  const sections = new Map<number, { end: number; ids: string[] }>();
  for (const { id, open, range } of [...passages].sort(
    (a, b) => (a.range?.from ?? 0) - (b.range?.from ?? 0),
  )) {
    const section = open && range ? closest(doc, range.from, "banner") : null;
    if (!section) continue;
    const found = sections.get(section.pos);
    if (found) found.ids.push(id);
    else sections.set(section.pos, { end: section.pos + section.node.nodeSize - 1, ids: [id] });
  }
  return [...sections.values()].map(({ end, ids }) =>
    Decoration.widget(
      end,
      () => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "doc-comment-count";
        button.contentEditable = "false";
        button.setAttribute("aria-label", t("docs.commentsCount", { count: ids.length }));
        button.textContent = String(ids.length);
        button.addEventListener("click", () => onClick(ids[0]));
        return button;
      },
      {
        key: `comments-${ids.join()}`,
        side: 1,
        ignoreSelection: true,
        stopEvent: () => true,
      },
    ),
  );
}

export function passagesPlugin(onClick: (id: string) => void): Plugin {
  return new Plugin<PlacedPassage[]>({
    key: passagesKey,
    state: {
      init: () => [],
      apply(transaction, passages, _oldState, newState) {
        const replaced = transaction.getMeta(passagesKey) as PlacedPassage[] | undefined;
        if (replaced) return replaced;
        if (!transaction.docChanged) return passages;
        return passages.map((passage) => {
          if (isFromYjs(transaction)) {
            return { ...passage, range: findAnchor(newState, passage.anchor) };
          }
          if (!passage.range) return passage;
          const from = transaction.mapping.map(passage.range.from, 1);
          const to = transaction.mapping.map(passage.range.to, -1);
          return { ...passage, range: from < to ? { from, to } : null };
        });
      },
    },
    props: {
      decorations(state) {
        const passages = passagesKey.getState(state) ?? [];
        if (!passages.length) return null;
        const decorations = passages.flatMap(({ id, active, range }) =>
          range
            ? [
                Decoration.inline(range.from, range.to, {
                  class: active ? "doc-passage is-active" : "doc-passage",
                  "data-thread": id,
                }),
              ]
            : [],
        );
        return DecorationSet.create(state.doc, [
          ...decorations,
          ...countsIn(state.doc, passages, onClick),
        ]);
      },
      handleClick(view, pos) {
        // Not while selecting text. The shortest passage, if several overlap.
        if (!view.state.selection.empty) return false;
        const clicked = (passagesKey.getState(view.state) ?? [])
          .flatMap(({ id, range }) => (range ? [{ id, ...range }] : []))
          .filter(({ from, to }) => from <= pos && pos <= to)
          .sort((a, b) => a.to - a.from - (b.to - b.from))[0];
        if (clicked) onClick(clicked.id);
        return false;
      },
    },
  });
}

export function setPassages(editor: Editor, passages: Passage[]): void {
  const before = passagesKey.getState(editor.state) ?? [];
  if (!passages.length && !before.length) return;
  const placed = passages.map((passage) => ({
    ...passage,
    range: findAnchor(editor.state, passage.anchor),
  }));
  editor.view.dispatch(editor.state.tr.setMeta(passagesKey, placed));
}

/** The section with its first line as the title. Otherwise, the last heading before `pos`. */
function sectionAt(doc: ProseMirrorNode, pos: number): PassageSection | null {
  const banner = closest(doc, pos, "banner")?.node;
  const title = banner?.firstChild?.isTextblock ? banner.firstChild.textContent.trim() : "";
  if (banner && title) return { title, icon: safeIcon(banner.attrs.icon) };
  let found: PassageSection | null = null;
  doc.nodesBetween(0, pos, (node, start) => {
    if (node.type.name === "heading" && start < pos && node.textContent.trim()) {
      found = { title: node.textContent.trim(), icon: safeIcon(node.attrs.icon) };
    }
    return !node.isTextblock;
  });
  return found;
}

/**
 * The threads whose passage is still in the page, and the section each one is in. As one text, so
 * it is easy to compare: `Record<string, PassageSection | null>`.
 */
export function placedThreads(state: EditorState): string {
  return JSON.stringify(
    Object.fromEntries(
      (passagesKey.getState(state) ?? []).flatMap(({ id, range }) =>
        range ? [[id, sectionAt(state.doc, range.from)]] : [],
      ),
    ),
  );
}

export function passageRange(
  state: EditorState,
  id: string,
): { from: number; to: number } | null {
  return passagesKey.getState(state)?.find((passage) => passage.id === id)?.range ?? null;
}
