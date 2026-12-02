import { Menu } from "@mantine/core";
import type { ReactNode } from "react";

/** A menu item with a tick while it is chosen or shown. */
export function ToggleItem({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Menu.Item
      onClick={onClick}
      aria-current={active || undefined}
      rightSection={active ? <span aria-hidden>✓</span> : null}
    >
      {children}
    </Menu.Item>
  );
}
