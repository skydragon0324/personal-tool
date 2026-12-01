import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { t } from "@/i18n";

import { closeSlashMenu, slashQuery, takeSlashQuery } from "../editor/slash";

export interface SlashItem {
  id: string;
  group: string;
  label: string;
  description: string;
  icon: ReactNode;
  /** A picture of what it adds. */
  preview: ReactNode;
  /** More words that find it. */
  keywords: string;
  /** Leave it out until something is typed, to keep the list short. */
  onlyWhenSearched?: boolean;
  run: () => unknown;
}

/** Items with a word that starts with what was typed come first. */
export function matchingItems<T extends Pick<SlashItem, "label" | "keywords" | "onlyWhenSearched">>(
  items: T[],
  query: string,
): T[] {
  const wanted = query.toLowerCase();
  if (!wanted) return items.filter((item) => !item.onlyWhenSearched);
  const score = (item: T) => {
    const text = `${item.label} ${item.keywords}`.toLowerCase();
    if (text.split(/\s+/).some((word) => word.startsWith(wanted))) return 2;
    return text.includes(wanted) ? 1 : 0;
  };
  return items
    .map((item) => ({ item, score: score(item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

const WIDTH = 580;
/** Narrower than this, there is only room for the list. */
const MIN_WIDTH = 480;
const LIST_WIDTH = 270;
const EDGE = 8;

/**
 * The menu of blocks to add, opened by typing "/" or with the + button. The list is on the left,
 * and the chosen item is explained on the right if there is room.
 */
export function SlashMenu({
  editor,
  shellRef,
  items,
  keyRef,
}: {
  editor: Editor;
  shellRef: RefObject<HTMLDivElement | null>;
  items: () => SlashItem[];
  /** Set to what handles keys while the menu is open. */
  keyRef: { current: (event: KeyboardEvent) => boolean };
}) {
  const id = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const query = useEditorState({
    editor,
    selector: ({ editor: current }) => (current.isDestroyed ? null : slashQuery(current.state)),
  });
  const [selected, setSelected] = useState(0);
  const text = query?.text ?? null;
  useEffect(() => setSelected(0), [text]);

  const shown = text === null ? [] : matchingItems(items(), text);
  const current = shown[Math.min(selected, shown.length - 1)];
  const isOpen = query !== null && (shown.length > 0 || query.text.length < 4);

  function choose(item: SlashItem) {
    takeSlashQuery(editor);
    item.run();
  }

  keyRef.current = (event) => {
    if (!isOpen || event.isComposing) return false;
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move && shown.length) {
      const index = Math.max(0, shown.indexOf(current));
      setSelected((index + move + shown.length) % shown.length);
      return true;
    }
    if ((event.key === "Enter" || event.key === "Tab") && current && !event.shiftKey) {
      choose(current);
      return true;
    }
    if (event.key === "Escape") {
      closeSlashMenu(editor);
      return true;
    }
    return false;
  };

  const available = window.innerWidth - 2 * EDGE;
  const isWide = available >= MIN_WIDTH && shown.length > 0;
  const width = isWide ? Math.min(WIDTH, available) : Math.min(LIST_WIDTH, available);

  const start = query?.from;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const shell = shellRef.current;
    if (!menu || !shell || start === undefined || editor.isDestroyed) return;
    const line = editor.view.coordsAtPos(Math.min(start, editor.state.doc.content.size));
    const origin = shell.getBoundingClientRect();
    const height = menu.offsetHeight;
    const above = line.bottom + height + EDGE > window.innerHeight && line.top > height + EDGE;
    const left = Math.max(EDGE, Math.min(line.left, window.innerWidth - width - EDGE));
    menu.style.left = `${left - origin.left}px`;
    menu.style.top = `${(above ? line.top - height - 6 : line.bottom + 6) - origin.top}px`;
  });

  // For screen readers: the focus stays in the text, and this says which item is chosen.
  const activeId = isOpen && current ? `${id}-${current.id}` : null;
  useEffect(() => {
    if (editor.isDestroyed) return;
    const { dom } = editor.view;
    if (activeId) {
      dom.setAttribute("aria-controls", id);
      dom.setAttribute("aria-activedescendant", activeId);
    } else {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    }
  }, [activeId, editor, id]);

  useEffect(() => {
    const option = activeId ? document.getElementById(activeId) : null;
    option?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  if (!isOpen) return null;
  let group = "";
  return (
    <div
      ref={menuRef}
      className="doc-floating doc-slash"
      style={{ width }}
      // Keep the cursor in the text.
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="doc-slash-main">
        <div
          id={id}
          role="listbox"
          aria-label={t("docEditor.addBlock")}
          className="doc-slash-list"
          style={{ width: isWide ? LIST_WIDTH : "100%" }}
        >
          {shown.map((item) => {
            const showGroup = !text && item.group !== group;
            group = item.group;
            return (
              <div key={item.id} role="presentation">
                {showGroup ? (
                  <p className="doc-slash-group" role="presentation">
                    {item.group}
                  </p>
                ) : null}
                <button
                  type="button"
                  id={`${id}-${item.id}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={item === current}
                  aria-describedby={isWide && item === current ? `${id}-description` : undefined}
                  className="doc-slash-item"
                  onMouseMove={() => setSelected(shown.indexOf(item))}
                  onClick={() => choose(item)}
                >
                  {item.icon}
                  <span className="min-w-0">{item.label}</span>
                </button>
              </div>
            );
          })}
        </div>
        {shown.length ? null : (
          <p className="doc-slash-group" role="status">
            {t("docEditor.noBlocks")}
          </p>
        )}
        {isWide ? (
          <div className="doc-slash-preview">
            <p className="m-0 text-base font-bold" aria-hidden>
              {current.label}
            </p>
            <p
              id={`${id}-description`}
              className="m-0 mt-1 text-sm text-[var(--app-text-muted)]"
            >
              {current.description}
            </p>
            <div className="doc-preview" aria-hidden>
              {current.preview}
            </div>
          </div>
        ) : null}
      </div>
      {isWide ? (
        <p className="doc-slash-keys" aria-hidden>
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> {t("docEditor.keysMove")}
          </span>
          <span>
            <kbd>Enter</kbd> {t("docEditor.keysInsert")}
          </span>
          <span>
            <kbd>Esc</kbd> {t("docEditor.keysClose")}
          </span>
        </p>
      ) : null}
    </div>
  );
}
