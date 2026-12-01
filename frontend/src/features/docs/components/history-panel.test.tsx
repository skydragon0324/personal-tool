import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { apiClient } from "@/lib/api-client";

import type { DocPage } from "../types";
import { HistoryPanel, PreviousVersion } from "./history-panel";

jest.mock("./page-content", () => ({
  PageContent: ({ content }: { content: { text: string } }) => <p>{content.text}</p>,
}));

const mockSaveBefore = jest.fn();
jest.mock("./doc-actions", () => ({ saveBefore: (ids: string[]) => mockSaveBefore(ids) }));

const api = jest.mocked(apiClient);
jest.mock("@/lib/api-client", () => ({
  ...jest.requireActual<typeof import("@/lib/api-client")>("@/lib/api-client"),
  apiClient: {
    listDocRevisions: jest.fn(),
    getDocRevision: jest.fn(),
    getDocPage: jest.fn(),
    restoreDocRevision: jest.fn(),
  },
}));

const page = {
  id: "page",
  doc_id: "doc",
  contributors: [{ id: "sky", display_name: "Sky" }],
} as unknown as DocPage;

const revision = (id: string, version: number, kind: string, minutesAgo: number) => ({
  id,
  version,
  kind,
  title: `Title ${id}`,
  user_name: "Sky",
  contributor_names: id === "old" ? ["Sky", "Alex"] : ["Sky"],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});

function History({ canRestore }: { canRestore: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <>
      {selected ? (
        <PreviousVersion
          page={page}
          revisionId={selected}
          canRestore={canRestore}
          onClose={() => setSelected(null)}
        />
      ) : (
        <p>the live page</p>
      )}
      <HistoryPanel page={page} selectedId={selected} onSelect={setSelected} />
    </>
  );
}

async function openOld(canRestore = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <History canRestore={canRestore} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  const list = await screen.findByRole("list", { name: "Versions" });
  const rows = await within(list).findAllByRole("button");
  await userEvent.click(rows[2]);
  await screen.findByText("text of old");
  return rows;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSaveBefore.mockResolvedValue(true);
  api.listDocRevisions.mockResolvedValue([
    // The newest one is not what the page shows.
    revision("copy", 9, "conflict", 0),
    revision("now", 3, "edit", 0),
    revision("old", 2, "restore", 0),
  ] as never);
  api.getDocRevision.mockImplementation((_page, id) =>
    Promise.resolve({
      ...revision(id, 2, "restore", 0),
      content: { text: `text of ${id}` },
    } as never),
  );
});

it("shows an earlier version in place of the page, and goes back", async () => {
  const [conflict, current, old] = await openOld();
  expect(conflict).toHaveTextContent("Kept after a conflict");
  expect(current).toHaveTextContent("Current");
  expect(old).toHaveTextContent(/Today.*Sky, Alex · Restored.*Selected/);
  expect(old).toHaveAttribute("aria-pressed", "true");
  expect(current).toHaveAttribute("aria-pressed", "false");
  expect(screen.queryByText("the live page")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Title old" })).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(
    /Viewing a previous version • Today.* by Sky, Alex \(read-only\)/,
  );

  await userEvent.click(screen.getByRole("button", { name: "Return to current" }));
  expect(screen.getByText("the live page")).toBeInTheDocument();
  expect(current).toHaveAttribute("aria-pressed", "true");
  // The button that had the focus is gone.
  expect(current).toHaveFocus();
  expect(api.restoreDocRevision).not.toHaveBeenCalled();
});

it("saves first, then restores with the page's newest version", async () => {
  await openOld();
  api.getDocPage.mockResolvedValue({ version: 7 } as never);
  api.restoreDocRevision.mockResolvedValue({ ...page, version: 8 });
  const restore = screen.getByRole("button", { name: "Restore this version" });

  mockSaveBefore.mockResolvedValueOnce(false);
  await userEvent.click(restore);
  await waitFor(() => expect(mockSaveBefore).toHaveBeenCalledWith(["page"]));
  expect(api.restoreDocRevision).not.toHaveBeenCalled();

  await userEvent.click(restore);
  await screen.findByText("the live page");
  expect(api.restoreDocRevision.mock.calls).toEqual([["page", "old", 7]]);
});

it("cannot restore a page that cannot be edited", async () => {
  await openOld(false);
  expect(screen.getByRole("button", { name: "Return to current" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Restore this version" })).not.toBeInTheDocument();
});
