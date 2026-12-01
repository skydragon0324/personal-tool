import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useParams } from "react-router";

import { apiClient } from "@/lib/api-client";
import { RequestStub } from "@/test/request-stub";
import { stubGlobal, unstubAllGlobals } from "@/test/stub-globals";

import { keepOrder } from "../utils/doc-order";
import { BoardDocs } from "./board-docs";
import { DocsPage } from "./docs-page";

jest.mock("@/features/shell/components/page-header", () => ({
  PageHeader: ({ children }: { children: React.ReactNode }) => <header>{children}</header>,
}));

jest.mock("./doc-view", () => ({
  DocView: ({ docId, boardId }: { docId: string; boardId: string | null }) => (
    <p>
      open: {docId} on {boardId ?? "any board"}
    </p>
  ),
}));

const api = jest.mocked(apiClient);
jest.mock("@/lib/api-client", () => ({
  ...jest.requireActual<typeof import("@/lib/api-client")>("@/lib/api-client"),
  apiClient: {
    listDocs: jest.fn(),
    getDoc: jest.fn(),
    listBoards: jest.fn(),
    createDoc: jest.fn(),
    createDocFromTemplate: jest.fn(),
  },
}));

const board = (id: string, name: string) => ({
  id,
  name,
  role: "owner",
  position: 0,
  archived_at: null,
});
const doc = (title: string, boardId: string) => ({
  id: title,
  title,
  board_id: boardId,
  board_name: boardId,
  owner_name: "Sky",
  role: "edit",
  page_count: 1,
  template_kind: null,
  match: null,
  archived_at: null,
  updated_at: "2026-01-01T00:00:00Z",
});

function MainPage() {
  const { docId, pageId } = useParams();
  return <DocsPage docId={docId ?? null} pageId={pageId ?? null} />;
}

function BoardTab({ boardId }: { boardId: string }) {
  const { docId, pageId } = useParams();
  return (
    <BoardDocs
      boardId={boardId}
      boardName={boardId}
      docId={docId ?? null}
      pageId={pageId ?? null}
    />
  );
}

function open(path: string, loadDoc: () => Promise<null> | null = () => null) {
  const router = createMemoryRouter(
    [
      { path: "/docs", element: <MainPage /> },
      { path: "/docs/:docId", element: <MainPage />, loader: loadDoc },
      ...["alpha", "beta"].flatMap((id) =>
        ["", "/:docId"].map((rest) => ({
          path: `/boards/${id}/documents${rest}`,
          element: <BoardTab key={id} boardId={id} />,
        })),
      ),
    ],
    { initialEntries: [path] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return router;
}

afterEach(unstubAllGlobals);

beforeEach(() => {
  jest.clearAllMocks();
  stubGlobal("Request", RequestStub);
  window.sessionStorage.clear();
  window.localStorage.clear();
  api.listBoards.mockResolvedValue([board("alpha", "Alpha"), board("beta", "Beta")] as never);
  api.listDocs.mockResolvedValue([]);
  api.getDoc.mockImplementation((id) =>
    Promise.resolve({ ...doc(id, id.startsWith("Beta") ? "beta" : "alpha"), pages: [] } as never),
  );
});

async function fillIn(title: string) {
  const sidebar = screen.getByRole("complementary", { name: "Documents" });
  await userEvent.click(await within(sidebar).findByRole("button", { name: "New document" }));
  const dialog = await screen.findByRole("dialog");
  await userEvent.type(within(dialog).getByRole("textbox", { name: /Document title/ }), title);
  return dialog;
}

it("creates on the board without asking for one, then opens the document", async () => {
  api.createDoc.mockResolvedValue({ id: "new", pages: [] } as never);
  const router = open("/boards/beta/documents");
  const dialog = await fillIn("Beta decisions");
  expect(dialog).toHaveTextContent("Board: Beta");
  expect(within(dialog).queryByRole("textbox", { name: /^Board/ })).not.toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "Create document" }));
  // It opens on the board.
  await screen.findByText("open: new on beta");
  expect(router.state.location.pathname).toBe("/boards/beta/documents/new");
  expect(api.createDoc.mock.calls[0][0]).toMatchObject({
    board_id: "beta",
    title: "Beta decisions",
    first_page_title: "Beta decisions",
  });
  // Back goes to the board's list, not to the main page or the form.
  await act(() => router.navigate(-1));
  expect(router.state.location.pathname).toBe("/boards/beta/documents");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("keeps what was typed after a failure, and tries again with the same id", async () => {
  api.createDoc.mockRejectedValueOnce(new Error("offline"));
  open("/boards/beta/documents");
  const dialog = await fillIn("Beta decisions");
  const submit = within(dialog).getByRole("button", { name: "Create document" });
  await userEvent.click(submit);
  await waitFor(() => expect(submit).toBeEnabled());
  expect(within(dialog).getByRole("textbox", { name: /Document title/ })).toHaveValue(
    "Beta decisions",
  );

  // While it is being created, it cannot be cancelled: the document would still appear.
  let finish: (value: never) => void = () => undefined;
  api.createDoc.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await userEvent.click(submit);
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  act(() => finish({ id: "new", pages: [] } as never));
  await screen.findByText("open: new on beta");
  const ids = api.createDoc.mock.calls.map(([payload]) => payload.request_id);
  expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(ids).toEqual([ids[0], ids[0]]);
});

it("uses a new id for another document, and cancelling creates nothing", async () => {
  api.createDoc.mockRejectedValue(new Error("offline"));
  const router = open("/boards/beta/documents");
  for (const title of ["One", "Two"]) {
    const dialog = await fillIn(title);
    await userEvent.click(within(dialog).getByRole("button", { name: "Create document" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled(),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  }
  const [first, second] = api.createDoc.mock.calls.map(([payload]) => payload.request_id);
  expect(first).not.toBe(second);
  expect(router.state.location.pathname).toBe("/boards/beta/documents");
});

it("never shows a late answer for another board", async () => {
  let answerAlpha: (docs: never) => void = () => undefined;
  api.listDocs.mockImplementation((_show, _query, boardId) =>
    boardId === "alpha"
      ? new Promise((resolve) => (answerAlpha = resolve))
      : Promise.resolve([doc("Beta decisions", "beta")] as never),
  );
  const router = open("/boards/alpha/documents");
  await waitFor(() => expect(api.listDocs).toHaveBeenCalledWith("active", "", "alpha"));
  await act(() => router.navigate("/boards/beta/documents"));
  await screen.findByRole("link", { name: "Beta decisions" });
  await act(async () => answerAlpha([doc("Alpha release notes", "alpha")] as never));
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.queryByText("Alpha release notes")).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/boards/beta/documents/Beta decisions");
});

it("has no way to create on a board where the user cannot, and one more when it is empty", async () => {
  open("/boards/alpha/documents");
  await screen.findByText("No documents on this board yet");
  expect(await screen.findAllByRole("button", { name: "New document" })).toHaveLength(2);
});

it("only shows the list for an archived board", async () => {
  api.listBoards.mockResolvedValue([board("beta", "Beta")] as never);
  api.listDocs.mockResolvedValue([doc("Old notes", "alpha")] as never);
  open("/boards/alpha/documents");
  await screen.findByRole("link", { name: "Old notes" });
  await waitFor(() => expect(api.listBoards).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: "New document" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Import file" })).not.toBeInTheDocument();
});

it("asks for a board on the main page, which lists every board's documents", async () => {
  api.createDoc.mockResolvedValue({ id: "new", pages: [] } as never);
  api.listDocs.mockResolvedValue([doc("Alpha release notes", "alpha")] as never);
  open("/docs");
  await screen.findByRole("link", { name: "Alpha release notes" });
  expect(api.listDocs).toHaveBeenCalledWith("active", "", null);
  await userEvent.click(screen.getByRole("button", { name: "New document" }));
  const dialog = await screen.findByRole("dialog");
  await userEvent.type(within(dialog).getByRole("textbox", { name: /Document title/ }), "Plan");
  await userEvent.click(within(dialog).getByRole("textbox", { name: /^Board/ }));
  await userEvent.click(await screen.findByRole("option", { name: "Beta", hidden: true }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Create document" }));
  await screen.findByText("open: new on any board");
  expect(api.createDoc.mock.calls[0][0]).toMatchObject({ board_id: "beta", title: "Plan" });
});

describe.each([
  ["/boards/alpha/documents", "alpha"],
  ["/docs", "any board"],
])("the documents beside the open one, on %s", (base, where) => {
  const path = (router: ReturnType<typeof open>) =>
    decodeURIComponent(router.state.location.pathname);

  beforeEach(() => {
    api.listDocs.mockImplementation((_show, query) =>
      Promise.resolve(
        (query ? [doc("Other", "alpha")] : [doc("First", "alpha"), doc("Second", "alpha")]) as never,
      ),
    );
  });

  it("opens the first document, and others without leaving", async () => {
    const router = open(base);
    await screen.findByText(`open: First on ${where}`);
    expect(path(router)).toBe(`${base}/First`);
    expect(screen.getByRole("link", { name: "First" })).toHaveAttribute("aria-current", "true");

    await userEvent.click(screen.getByRole("link", { name: "Second" }));
    await screen.findByText(`open: Second on ${where}`);
    expect(path(router)).toBe(`${base}/Second`);
    await act(() => router.navigate(-1));
    await screen.findByText(`open: First on ${where}`);
  });

  it("keeps the open document, its pages and the search while searching", async () => {
    const router = open(`${base}/Second`);
    const search = await screen.findByRole("searchbox");
    await userEvent.type(search, "other");
    await screen.findByRole("link", { name: "Other" });
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "First" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("link", { name: "Second" })).toBeInTheDocument();
    expect(screen.getByText(/Open now/)).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Pages" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "Other" }));
    await screen.findByText(`open: Other on ${where}`);
    expect(path(router)).toBe(`${base}/Other`);
    expect(search).toHaveValue("other");
  });
});

it("shows the whole list at its own address, without opening a document", async () => {
  const days = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString();
  api.listDocs.mockResolvedValue([
    { ...doc("Launch plan", "alpha"), updated_at: days(0) },
    { ...doc("Old notes", "alpha"), updated_at: days(3), owner_name: null },
  ] as never);
  const router = open("/boards/alpha/documents/First");
  await userEvent.click(await screen.findByRole("link", { name: "Documents" }));
  expect(router.state.location.search).toBe("?view=list");

  const table = await screen.findByRole("table");
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Name", "Owner", "Updated"]);
  const [, first, second] = within(table).getAllByRole("row");
  expect(within(first).getAllByRole("cell")[0]).toHaveTextContent("Sky");
  expect(within(first).getAllByRole("cell")[1]).toHaveTextContent("Now");
  expect(within(second).getAllByRole("cell")[0]).toHaveTextContent("Deleted user");
  expect(within(second).getAllByRole("cell")[1]).toHaveTextContent("3 days ago");
  expect(screen.getByRole("button", { name: "Import file" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New document" })).toBeInTheDocument();
  expect(screen.queryByText(/^open:/)).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/boards/alpha/documents");

  // Without `view=list`, the first one opens again.
  await act(() => router.navigate("/boards/alpha/documents"));
  await screen.findByText("open: Launch plan on alpha");
  await act(() => router.navigate("/boards/alpha/documents?view=list"));
  await userEvent.click(await screen.findByRole("link", { name: "Old notes" }));
  await screen.findByText("open: Old notes on alpha");
});

it("can filter the list, and says why it is empty", async () => {
  api.listDocs.mockImplementation((show) =>
    Promise.resolve((show === "wikis" ? [] : [doc("Plan", "alpha")]) as never),
  );
  open("/docs?view=list");
  await screen.findByRole("link", { name: "Plan" });
  await userEvent.click(screen.getByRole("button", { name: "Show: All" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Wikis" }));
  await screen.findByText(/No wikis yet/);
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show: Wikis" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "New document" })).toHaveLength(1);
});

it("only gives menus and dialogs the document colours while documents are open", () => {
  const { unmount } = render(
    <MantineProvider env="test">
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider
          router={createMemoryRouter([{ path: "/", element: <MainPage /> }])}
        />
      </QueryClientProvider>
    </MantineProvider>,
  );
  expect(document.documentElement.dataset.area).toBe("docs");
  unmount();
  expect(document.documentElement.dataset.area).toBeUndefined();
});

it("still opens the first document after a click cancels it", async () => {
  api.listDocs.mockResolvedValue([doc("First", "alpha")] as never);
  let finish: () => void = () => undefined;
  // The first move has to wait, as it does when the page still has to be downloaded.
  const waiting = jest
    .fn<Promise<null> | null, []>()
    .mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(null))))
    .mockReturnValue(null);
  const router = open("/docs", waiting);
  await waitFor(() => expect(waiting).toHaveBeenCalledTimes(1));
  expect(router.state.location.pathname).toBe("/docs");
  await act(() => router.navigate("/docs"));
  await screen.findByText("open: First on any board");
  await act(async () => finish());
  expect(router.state.location.pathname).toBe("/docs/First");
});

it("does not list a document of another board, even when its address is opened", async () => {
  api.listDocs.mockResolvedValue([doc("Alpha release notes", "alpha")] as never);
  open("/boards/alpha/documents/Beta%20decisions");
  // `DocView` then moves to the main page. Here, it is only a stand-in.
  await screen.findByText("open: Beta decisions on alpha");
  await screen.findByRole("link", { name: "Alpha release notes" });
  await waitFor(() => expect(api.getDoc).toHaveBeenCalled());
  expect(screen.queryByRole("link", { name: "Beta decisions" })).not.toBeInTheDocument();
});

it("keeps documents in the same place, with new ones first", () => {
  const ids = (...list: string[]) => list.map((id) => ({ id }));
  expect(keepOrder(ids("b", "a"), [])).toEqual(ids("b", "a"));
  // "c" was edited last, "n" and "m" are new, and "x" is gone.
  expect(keepOrder(ids("n", "c", "m", "a", "b"), ["a", "b", "x", "c"])).toEqual(
    ids("n", "m", "a", "b", "c"),
  );
});
