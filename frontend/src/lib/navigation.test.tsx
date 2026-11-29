import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, createRef, type ReactNode } from "react";
import { createMemoryRouter, MemoryRouter, RouterProvider, useLocation } from "react-router";

import Link from "@/components/link";
import { RequestStub } from "@/test/request-stub";
import { stubGlobal, unstubAllGlobals } from "@/test/stub-globals";

import { usePathname, useRouter, withoutTrailingSlash } from "./navigation";

function at(path: string) {
  return ({ children }: { children: ReactNode }) => createElement(MemoryRouter, { initialEntries: [path] }, children);
}

describe("navigation", () => {
  beforeEach(() => stubGlobal("Request", RequestStub));
  afterEach(unstubAllGlobals);

  it("reads the path and the query string", () => {
    const { result } = renderHook(() => ({ path: usePathname(), query: useRouter().query }), {
      wrapper: at("/notepad?note=n1&new=1#top"),
    });
    expect(result.current).toEqual({ path: "/notepad", query: { note: "n1", new: "1" } });
  });

  it("keeps the same router object between renders, so effects that use it do not repeat", () => {
    const { result, rerender } = renderHook(() => useRouter(), { wrapper: at("/today") });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("push adds a history entry and replace does not", async () => {
    let app!: ReturnType<typeof useRouter>;
    function Page() {
      app = useRouter();
      return createElement("p", null, useLocation().pathname);
    }
    const router = createMemoryRouter([{ path: "*", Component: Page }], { initialEntries: ["/a"] });
    render(createElement(RouterProvider, { router }));

    await act(async () => app.push("/b"));
    expect(router.state.historyAction).toBe("PUSH");
    await act(async () => app.replace("/c"));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(screen.getByText("/c")).toBeInTheDocument();

    await act(() => router.navigate(-1));
    expect(screen.getByText("/a")).toBeInTheDocument();
  });

  it("removes slashes at the end of an address, but keeps the rest", () => {
    const url = (pathname: string, search = "", hash = "") => withoutTrailingSlash({ pathname, search, hash });
    expect(url("/today/")).toBe("/today");
    expect(url("/boards/b1/", "?task=t1", "#x")).toBe("/boards/b1?task=t1#x");
    expect(url("/today")).toBeNull();
    expect(url("/")).toBeNull();
    // Never another site's address.
    expect(url("//evil.example/")).toBe("/evil.example");
  });
});

describe("Link", () => {
  it("is a normal link that moves without reloading, and passes on its ref and attributes", async () => {
    const ref = createRef<HTMLAnchorElement>();
    function Path() {
      return createElement("p", null, useLocation().pathname);
    }
    render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/today"] },
        createElement(Link, { href: "/boards/b1?task=t1", ref, className: "row", "aria-current": "page" }, "Open"),
        createElement(Path),
      ),
    );
    const link = screen.getByRole("link", { name: "Open" });
    expect(link).toHaveAttribute("href", "/boards/b1?task=t1");
    expect(link).toHaveClass("row");
    expect(link).toHaveAttribute("aria-current", "page");
    expect(ref.current).toBe(link);

    await userEvent.click(link);
    expect(screen.getByText("/boards/b1")).toBeInTheDocument();
  });
});
