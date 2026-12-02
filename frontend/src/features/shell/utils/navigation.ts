export type AppSection =
  | "today"
  | "myTasks"
  | "calendar"
  | "inbox"
  | "reports"
  | "boards"
  | "docs"
  | "plans"
  | "notepad"
  | "schedule";

export function isBoardsPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return pathname === "/boards" || pathname.startsWith("/boards/");
}

// A board, or anything in its Documents tab.
const BOARD_PATH = /^\/boards\/([^/]+)(?:\/documents(?:\/.*)?)?$/;

export function isBoardDetailPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return BOARD_PATH.test(pathname);
}

export function isBoardsIndexPath(pathname: string | null): boolean {
  return pathname === "/boards";
}

export function sectionFromPath(pathname: string | null): AppSection {
  if (pathname === "/today" || pathname?.startsWith("/today/")) return "today";
  if (pathname === "/my-tasks") return "myTasks";
  if (pathname === "/calendar") return "calendar";
  if (pathname === "/inbox" || pathname?.startsWith("/inbox/")) return "inbox";
  if (pathname === "/reports") return "reports";
  if (pathname === "/docs" || pathname?.startsWith("/docs/")) return "docs";
  if (pathname === "/plans" || pathname?.startsWith("/plans/")) return "plans";
  if (pathname === "/notepad" || pathname?.startsWith("/notepad/")) return "notepad";
  if (pathname === "/schedule" || pathname?.startsWith("/schedule/")) return "schedule";
  return "boards";
}

export function boardIdFromPath(pathname: string | null): string | undefined {
  if (!isBoardDetailPath(pathname) || !pathname) return undefined;
  return pathname.match(BOARD_PATH)?.[1];
}
