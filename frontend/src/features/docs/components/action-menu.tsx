import { Menu } from "@mantine/core";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { ChevronLeftIcon, ChevronRightIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";

import type { MenuEntry, MenuItem } from "../editor/menus";

/** A menu made from a list. Lists inside it open in its place, so it also works on phones. */
export function ActionMenu({
  opened,
  onChange,
  label,
  entries,
  children,
  onClosed,
}: {
  opened: boolean;
  onChange: (opened: boolean) => void;
  label: string;
  /** Only called while the menu is open. */
  entries: () => MenuEntry[];
  /** The button that opens it. */
  children: ReactNode;
  /** It closed and nothing else took the focus, so move it back to the text. */
  onClosed: () => void;
}) {
  const [path, setPath] = useState<string[]>([]);
  const dropdownRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened) setPath([]);
  }, [opened]);

  const wasOpened = useRef(false);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  useEffect(() => {
    const closed = wasOpened.current && !opened;
    wasOpened.current = opened;
    if (!closed) return;
    // Not if the chosen action opened something that took the focus. It can still be in the menu,
    // which fades out, or on the button that opened it, which can move or disappear.
    const timer = setTimeout(() => {
      const { activeElement } = document;
      if (
        !activeElement ||
        activeElement === document.body ||
        activeElement.getAttribute("aria-haspopup") === "menu" ||
        dropdownRef.current?.contains(activeElement)
      ) {
        onClosedRef.current();
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [opened]);

  // The item that had focus is gone after another list opens.
  const pathKey = path.join("/");
  const shownPath = useRef(pathKey);
  useEffect(() => {
    if (shownPath.current === pathKey) return;
    shownPath.current = pathKey;
    if (opened) dropdownRef.current?.querySelector<HTMLElement>("[data-menu-item]")?.focus();
  }, [opened, pathKey]);

  let shown = opened ? entries() : [];
  const parents: MenuItem[] = [];
  for (const id of path) {
    const parent = shown.find((entry): entry is MenuItem => entry !== "divider" && entry.id === id);
    if (!parent?.items) break;
    parents.push(parent);
    shown = parent.items;
  }
  const parent = parents.at(-1);

  return (
    <Menu
      opened={opened}
      onChange={onChange}
      position="bottom-start"
      shadow="md"
      width={230}
      withinPortal
      // It goes back to the text instead of the button, which may have moved or gone.
      returnFocus={false}
    >
      <Menu.Target>{children}</Menu.Target>
      <Menu.Dropdown
        ref={dropdownRef}
        aria-label={label}
        className="max-h-[min(26rem,70vh)] overflow-y-auto"
      >
        {parent ? (
          <>
            <Menu.Item
              closeMenuOnClick={false}
              leftSection={<ChevronLeftIcon size={14} />}
              aria-label={t("docEditor.backFrom", { name: parent.label })}
              onClick={() => setPath(path.slice(0, parents.length - 1))}
            >
              {parent.label}
            </Menu.Item>
            <Menu.Divider />
          </>
        ) : null}
        {shown.map((entry, index) => {
          if (entry === "divider") return <Menu.Divider key={`divider-${index}`} />;
          const { id, items } = entry;
          return (
            <Menu.Item
              key={id}
              disabled={entry.disabled}
              color={entry.danger ? "red" : undefined}
              closeMenuOnClick={!items}
              aria-current={entry.checked || undefined}
              leftSection={
                entry.swatch ? (
                  <span
                    aria-hidden
                    className="block h-4 w-4 rounded border border-[var(--app-border)]"
                    style={{ background: entry.swatch }}
                  />
                ) : entry.icon ? (
                  <span aria-hidden className="doc-mark" data-icon={entry.icon} />
                ) : undefined
              }
              rightSection={
                items ? (
                  <ChevronRightIcon size={14} />
                ) : entry.checked ? (
                  <span aria-hidden>✓</span>
                ) : undefined
              }
              onClick={() =>
                items ? setPath([...parents.map((item) => item.id), id]) : entry.run?.()
              }
            >
              {entry.label}
            </Menu.Item>
          );
        })}
      </Menu.Dropdown>
    </Menu>
  );
}
