import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as Y from "yjs";

import type { DocPage } from "../types";
import type { LiveSession } from "../utils/live-session";
import { PageHead } from "./page-head";

jest.mock("../hooks/use-docs", () => ({
  useDocMutations: () => ({ updatePageSettings: { mutate: jest.fn() } }),
}));

const page = {
  id: "page",
  doc_id: "doc",
  icon: null,
  cover: null,
  author_name: "Sky",
  contributors: [],
} as unknown as DocPage;

function open(subtitle: string) {
  const doc = new Y.Doc();
  doc.getText("title").insert(0, "Plan");
  doc.getText("subtitle").insert(0, subtitle);
  render(
    <MantineProvider env="test">
      <PageHead page={page} session={{ doc } as LiveSession} editable />
    </MantineProvider>,
  );
  return doc;
}

const subtitleBox = () => screen.queryByRole("textbox", { name: "Subtitle" });

it("has a title, but no empty subtitle", () => {
  open("");
  expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue("Plan");
  expect(subtitleBox()).not.toBeInTheDocument();
});

it("keeps a subtitle that a page already has, until it is cleared and left", async () => {
  const doc = open("Old words");
  await userEvent.clear(subtitleBox()!);
  expect(doc.getText("subtitle").toString()).toBe("");
  await userEvent.type(subtitleBox()!, "New");
  expect(doc.getText("subtitle").toString()).toBe("New");

  await userEvent.clear(subtitleBox()!);
  await userEvent.tab();
  expect(subtitleBox()).not.toBeInTheDocument();
});
