import { useCallback, useEffect, useMemo } from "react";
import { useBlocker, useLocation, useNavigate, type BlockerFunction } from "react-router";

import { hasUnsavedChanges, setUnsavedChanges } from "./unsaved-changes";

export interface AppRouter {
  /** The values after `?` in the current address. */
  query: Readonly<Record<string, string | undefined>>;
  push: (href: string) => void;
  /** Like `push`, but the current page is not kept in the browser history. */
  replace: (href: string) => void;
}

/** Router actions the app uses. Components use this instead of the routing library. */
export function useRouter(): AppRouter {
  const navigate = useNavigate();
  const { search } = useLocation();
  return useMemo(
    () => ({
      query: Object.fromEntries(new URLSearchParams(search)),
      push: (href: string) => void navigate(href),
      replace: (href: string) => void navigate(href, { replace: true }),
    }),
    [navigate, search],
  );
}

/** The current URL path without query string or hash. */
export function usePathname(): string {
  return useLocation().pathname;
}

/**
 * A new value every time something is opened, even the same address again. Add it to the
 * dependencies of an effect that calls `replace`. A click can cancel that before it is finished,
 * and if the address stays the same, nothing else runs the effect again.
 */
export function useVisit(): string {
  return useLocation().key;
}

// Changing only what comes after `?` stays on the same page.
const leavesUnsavedChanges: BlockerFunction = ({ currentLocation, nextLocation }) =>
  hasUnsavedChanges() && currentLocation.pathname !== nextLocation.pathname;

/**
 * For a page with a form. Stops links, Back and Forward while there are unsaved changes (see
 * `setUnsavedChanges`), until the user chooses. For closing or reloading, the browser asks.
 */
export function useLeaveGuard(): { blocked: boolean; stay: () => void; leave: () => void } {
  const blocker = useBlocker(leavesUnsavedChanges);

  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (!hasUnsavedChanges()) return;
      event.preventDefault();
      // Chrome before version 119 only asks when this is set.
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      setUnsavedChanges(false);
    };
  }, []);

  const stay = useCallback(() => blocker.reset?.(), [blocker]);
  const leave = useCallback(() => {
    setUnsavedChanges(false);
    blocker.proceed?.();
  }, [blocker]);
  return { blocked: blocker.state === "blocked", stay, leave };
}

/** The address without slashes at the end (`/today/` becomes `/today`), or null if it has none. */
export function withoutTrailingSlash({
  pathname,
  search,
  hash,
}: Pick<Location, "pathname" | "search" | "hash">): string | null {
  if (pathname === "/" || !pathname.endsWith("/")) return null;
  // A single slash at the start, so `//host/` is never read as another site's address.
  return `/${pathname.replace(/^\/+|\/+$/g, "")}${search}${hash}`;
}
