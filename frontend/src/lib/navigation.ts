import { useMemo } from "react";
import { useLocation, useNavigate } from "react-router";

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
