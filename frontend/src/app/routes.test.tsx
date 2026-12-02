import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, useEffect, type ReactNode } from "react";
import { createMemoryRouter, matchRoutes, RouterProvider } from "react-router";

import { RequestStub } from "@/test/request-stub";
import { stubGlobal, unstubAllGlobals } from "@/test/stub-globals";

import { routes } from "./routes";

const mockShellMounted = jest.fn();
const mockBoardMounted = jest.fn();
const mockDocsMounted = jest.fn();

jest.mock("@/features/shell/components/providers", () => ({
  Providers: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/features/shell/components/workspace-layout", () => ({
  WorkspaceLayout: function MockLayout({ children }: { children: ReactNode }) {
    useEffect(() => {
      mockShellMounted();
    }, []);
    return createElement("div", { "data-testid": "shell" }, children);
  },
}));
jest.mock("@/pages/login", () => ({ __esModule: true, default: () => "login page" }));
jest.mock("@/pages/register", () => ({ __esModule: true, default: () => "register page" }));
jest.mock("@/pages/today", () => ({ __esModule: true, default: () => "today page" }));
jest.mock("@/pages/my-tasks", () => ({ __esModule: true, default: () => "my tasks page" }));
jest.mock("@/pages/calendar", () => ({
  __esModule: true,
  default: function MockCalendar() {
    useEffect(() => {
      document.title = "Calendar title";
    }, []);
    return "calendar page";
  },
}));
jest.mock("@/pages/inbox", () => ({ __esModule: true, default: () => "inbox page" }));
jest.mock("@/pages/reports", () => ({ __esModule: true, default: () => "reports page" }));
jest.mock("@/pages/notepad", () => ({ __esModule: true, default: () => "notepad page" }));
jest.mock("@/pages/schedule", () => ({ __esModule: true, default: () => "schedule page" }));
jest.mock("@/pages/plans/index", () => ({ __esModule: true, default: () => "plans page" }));
jest.mock("@/pages/boards/index", () => ({ __esModule: true, default: () => "boards page" }));
// The real board and plan pages, with their content replaced by the id they receive.
jest.mock("@/features/board/components/board-page", () => ({
  BoardPage: function MockBoard({
    boardId,
    showDocuments,
    docId,
    pageId,
  }: {
    boardId: string;
    showDocuments: boolean;
    docId: string | null;
    pageId: string | null;
  }) {
    useEffect(() => {
      mockBoardMounted(boardId);
    }, [boardId]);
    return `board ${boardId}${showDocuments ? ` documents ${docId} ${pageId}` : ""}`;
  },
}));
jest.mock("@/features/docs/components/docs-page", () => ({
  DocsPage: function MockDocs({ docId, pageId }: { docId: string | null; pageId: string | null }) {
    useEffect(() => mockDocsMounted(), []);
    return `docs ${docId} page ${pageId}`;
  },
}));
jest.mock("@/features/tasks/components/task-page", () => ({
  TaskPage: ({ taskId }: { taskId: string }) => `task ${taskId}`,
}));
jest.mock("@/features/plans/components/plan-detail-page", () => ({
  PlanDetailPage: ({ planId }: { planId: string }) => {
    if (planId === "broken") throw new Error("page crashed");
    return `plan ${planId}`;
  },
}));

function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(createElement(RouterProvider, { router }));
  return router;
}

afterEach(unstubAllGlobals);

beforeEach(() => {
  stubGlobal("Request", RequestStub);
  mockShellMounted.mockClear();
  mockBoardMounted.mockClear();
  mockDocsMounted.mockClear();
  // ScrollRestoration scrolls the window, which jsdom does not support.
  window.scrollTo = jest.fn() as typeof window.scrollTo;
});

describe("routes", () => {
  it.each([
    ["/today", "today page"],
    ["/my-tasks", "my tasks page"],
    ["/calendar", "calendar page"],
    ["/inbox", "inbox page"],
    ["/reports", "reports page"],
    ["/notepad", "notepad page"],
    ["/schedule", "schedule page"],
    ["/docs", "docs null page null"],
    ["/docs/doc-1", "docs doc-1 page null"],
    ["/docs/doc-1/pages/page-1", "docs doc-1 page page-1"],
    ["/tasks/task-1?edit=1", "task task-1"],
    ["/plans", "plans page"],
    ["/plans/plan-1", "plan plan-1"],
    ["/boards", "boards page"],
    ["/boards/board-1?task=t1", "board board-1"],
    ["/boards/board-1/documents", "board board-1 documents null null"],
    ["/boards/board-1/documents/d1", "board board-1 documents d1 null"],
    ["/boards/board-1/documents/d1/pages/p1", "board board-1 documents d1 p1"],
  ])("opens %s directly, inside the workspace", async (path, text) => {
    open(path);
    expect(await screen.findByText(text)).toBe(screen.getByTestId("shell"));
  });

  it.each([
    ["/login", "login page"],
    ["/register", "register page"],
  ])("opens %s without the workspace", async (path, text) => {
    open(path);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByTestId("shell")).not.toBeInTheDocument();
  });

  it("redirects / to /today and keeps the query string", async () => {
    const router = open("/?from=mail");
    expect(await screen.findByText("today page")).toBeInTheDocument();
    expect(router.state.location).toMatchObject({ pathname: "/today", search: "?from=mail" });
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("keeps the workspace mounted when moving between its pages", async () => {
    const router = open("/today");
    await screen.findByText("today page");
    await act(() => router.navigate("/boards/board-1"));
    await act(() => router.navigate("/boards/board-2"));
    expect(await screen.findByText("board board-2")).toBeInTheDocument();
    expect(mockShellMounted).toHaveBeenCalledTimes(1);
  });

  it("keeps the board open when moving to its Documents tab and back, but not for another board", async () => {
    const router = open("/boards/board-1");
    await screen.findByText("board board-1");
    for (const [path, shown] of [
      ["", "null null"],
      ["/d1", "d1 null"],
      ["/d1/pages/p1", "d1 p1"],
      ["/d2/pages/p2", "d2 p2"],
    ]) {
      await act(() => router.navigate(`/boards/board-1/documents${path}`));
      expect(await screen.findByText(`board board-1 documents ${shown}`)).toBeInTheDocument();
    }
    await act(() => router.navigate(-4));
    expect(await screen.findByText("board board-1")).toBeInTheDocument();
    expect(mockBoardMounted).toHaveBeenCalledTimes(1);
    await act(() => router.navigate("/boards/board-2/documents"));
    expect(await screen.findByText("board board-2 documents null null")).toBeInTheDocument();
    expect(mockBoardMounted.mock.calls).toEqual([["board-1"], ["board-2"]]);
  });

  it("keeps the Documents page open when moving between documents", async () => {
    const router = open("/docs");
    await screen.findByText("docs null page null");
    await act(() => router.navigate("/docs/d1"));
    await act(() => router.navigate("/docs/d1/pages/p1"));
    await act(() => router.navigate("/docs/d2/pages/p2"));
    expect(await screen.findByText("docs d2 page p2")).toBeInTheDocument();
    expect(mockDocsMounted).toHaveBeenCalledTimes(1);
  });

  it("announces the title of each page opened after the first one", async () => {
    const router = open("/today");
    await screen.findByText("today page");
    const announcer = document.getElementById("route-announcer");
    expect(announcer).toHaveAttribute("aria-live", "assertive");
    expect(announcer).toBeEmptyDOMElement();

    await act(() => router.navigate("/calendar"));
    await waitFor(() => expect(announcer).toHaveTextContent("Calendar title"));
  });

  it("shows a not-found page with a link back, outside the workspace", async () => {
    const router = open("/no/such/page");
    expect(await screen.findByText("This page could not be found.")).toBeInTheDocument();
    expect(screen.queryByTestId("shell")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Go to Home" }));
    expect(await screen.findByText("today page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/today");
  });

  it("shows a reload button when a page crashes", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    open("/plans/broken");
    expect(await screen.findByRole("heading", { name: "Something went wrong on this page." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload the page" })).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("has a lazy loader for every page except the not-found page", () => {
    for (const path of ["/login", "/register", "/today", "/boards/b1", "/plans/p1"]) {
      expect(matchRoutes(routes, path)?.at(-1)?.route.lazy).toBeDefined();
    }
  });
});
