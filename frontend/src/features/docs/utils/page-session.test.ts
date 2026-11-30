import type { TiptapJSON } from "@/features/board/types";

import type { DocPage, DocPageUpdate } from "../types";
import { clearDocDrafts, draftStore } from "./doc-drafts";
import {
  AUTOSAVE_DELAY_MS,
  findSession,
  flushAllSessions,
  openSession,
  PageSession,
  sameContent,
  type PageSessionDeps,
} from "./page-session";

class Conflict extends Error {}

const text = (value: string): TiptapJSON => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
});

function pageOf(patch: Partial<DocPage> = {}): DocPage {
  return {
    id: "page-1",
    doc_id: "doc-1",
    parent_page_id: null,
    position: 0,
    title: "Title",
    version: 1,
    content: text("start"),
    updated_by_name: null,
    created_at: "",
    updated_at: "",
    ...patch,
  };
}

/** A stand-in for the server, with the same version check. */
function server(start = pageOf()) {
  const fake = {
    page: start,
    copies: [] as { title: string; content: TiptapJSON | null }[],
    offline: false,
    /** Saves the change but loses the reply. */
    loseReply: false,
    save: jest.fn(async (_id: string, payload: DocPageUpdate): Promise<DocPage> => {
      if (fake.offline) throw new Error("offline");
      if (payload.expected_version !== fake.page.version) throw new Conflict();
      fake.change(payload);
      if (fake.loseReply) {
        fake.loseReply = false;
        throw new Error("reply lost");
      }
      return fake.page;
    }),
    /** Someone else's change. */
    change: ({ title, content }: Partial<DocPageUpdate>) => {
      fake.page = {
        ...fake.page,
        version: fake.page.version + 1,
        ...(title === undefined ? {} : { title }),
        ...(content === undefined ? {} : { content }),
      };
    },
  };
  const deps: PageSessionDeps = {
    save: fake.save,
    load: async () => {
      if (fake.offline) throw new Error("offline");
      return fake.page;
    },
    keepCopy: async (_id, copy) => {
      if (fake.offline) throw new Error("offline");
      fake.copies.push(copy);
    },
    isConflict: (error) => error instanceof Conflict,
    drafts: draftStore("user-1"),
  };
  return { fake, deps };
}

const draft = () => draftStore("user-1").read("page-1");

beforeEach(() => {
  jest.useFakeTimers();
  window.localStorage.clear();
});

afterEach(() => {
  findSession("page-1")?.discard();
  jest.useRealTimers();
});

describe("autosave", () => {
  it("saves once typing stops, sending only what changed", async () => {
    const { fake, deps } = server();
    const session = new PageSession(fake.page, deps);
    session.edit({ content: text("a") });
    session.edit({ content: text("ab") });
    expect(session.getState().status).toBe("unsaved");
    expect(draft()).toMatchObject({ version: 1, content: text("ab") });
    expect(draft()).not.toHaveProperty("title");

    await jest.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(fake.save.mock.calls).toEqual([
      ["page-1", { expected_version: 1, content: text("ab") }],
    ]);
    expect(session.getState()).toMatchObject({ status: "saved", version: 2, seed: 0 });
    expect(draft()).toBeNull();
  });

  it("saves edits made during a save afterwards, one save at a time", async () => {
    const { fake, deps } = server();
    const replies: (() => void)[] = [];
    const session = new PageSession(fake.page, {
      ...deps,
      save: async (id, payload) => {
        await new Promise<void>((resolve) => replies.push(resolve));
        return fake.save(id, payload);
      },
    });
    session.edit({ content: text("first") });
    const flushed = session.flush();
    session.edit({ content: text("second") });
    void session.save();
    expect(session.getState().status).toBe("saving");
    await jest.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(replies).toHaveLength(1);

    replies[0]();
    await jest.advanceTimersByTimeAsync(0);
    expect(replies).toHaveLength(2);
    expect(session.getState().content).toEqual(text("second"));
    replies[1]();
    expect(await flushed).toBe(true);
    expect(fake.page).toMatchObject({ version: 3, content: text("second") });
    expect(session.getState().status).toBe("saved");
  });

  it("does not save an empty title, or one that was changed back", async () => {
    const { fake, deps } = server();
    const session = new PageSession(fake.page, deps);
    session.edit({ title: "New" });
    session.edit({ title: "Title" });
    expect(session.getState().status).toBe("saved");
    session.edit({ title: "  " });
    expect(await session.flush()).toBe(true);
    expect(fake.save).not.toHaveBeenCalled();
    expect(draft()).toBeNull();
  });
});

describe("when a save fails", () => {
  it("keeps the edits, and retrying saves them", async () => {
    const { fake, deps } = server();
    fake.offline = true;
    const session = new PageSession(fake.page, deps);
    session.edit({ title: "New", content: text("mine") });
    expect(await session.flush()).toBe(false);
    expect(session.getState()).toMatchObject({ status: "failed", content: text("mine") });
    expect(draft()).toMatchObject({ version: 1, title: "New", content: text("mine") });

    fake.offline = false;
    await session.save();
    expect(session.getState().status).toBe("saved");
    expect(fake.page).toMatchObject({ title: "New", content: text("mine") });
    expect(draft()).toBeNull();
  });

  it("restores the edits after the page is closed and opened again", async () => {
    const { fake, deps } = server();
    fake.offline = true;
    const first = new PageSession(fake.page, deps);
    first.edit({ content: text("mine") });
    await first.flush();

    fake.offline = false;
    const second = new PageSession(fake.page, deps);
    expect(second.getState()).toMatchObject({ status: "unsaved", content: text("mine") });
    expect(await second.flush()).toBe(true);
    expect(fake.page.content).toEqual(text("mine"));
  });

  it("asks what to do with restored edits if the page has changed since", async () => {
    const { fake, deps } = server();
    draftStore("user-1").write("page-1", { version: 1, content: text("mine") });
    fake.change({ content: text("theirs") });
    const session = new PageSession(fake.page, deps);
    expect(session.getState()).toMatchObject({ status: "conflict", content: text("mine") });
    expect(session.getState().remote?.content).toEqual(text("theirs"));
    expect(await session.flush()).toBe(false);
    expect(fake.save).not.toHaveBeenCalled();
  });

  it("drops restored edits that had been saved after all", () => {
    const { fake, deps } = server();
    draftStore("user-1").write("page-1", { version: 1, content: text("mine") });
    fake.change({ content: text("mine") });
    expect(new PageSession(fake.page, deps).getState().status).toBe("saved");
    expect(draft()).toBeNull();
  });

  it("does not report a conflict when only the reply to a save was lost", async () => {
    const { fake, deps } = server();
    fake.loseReply = true;
    const session = new PageSession(fake.page, deps);
    session.edit({ content: text("mine") });
    expect(await session.flush()).toBe(false);
    expect(await session.flush()).toBe(true);
    expect(session.getState()).toMatchObject({ status: "saved", version: 2, seed: 0 });
    expect(fake.page.version).toBe(2);
  });
});

describe("when someone else changes the page", () => {
  it("keeps both changes when one is the title and the other is the content", async () => {
    const { fake, deps } = server();
    const session = new PageSession(fake.page, deps);
    session.edit({ content: text("mine") });
    fake.change({ title: "Their title" });
    expect(await session.flush()).toBe(true);
    expect(fake.page).toMatchObject({ title: "Their title", content: text("mine") });
    expect(session.getState()).toMatchObject({ title: "Their title", seed: 0 });

    session.edit({ title: "My title" });
    fake.change({ content: text("theirs") });
    expect(await session.flush()).toBe(true);
    expect(fake.page).toMatchObject({ title: "My title", content: text("theirs") });
    // The editor has to load the other person's content.
    expect(session.getState()).toMatchObject({ content: text("theirs"), seed: 1 });
  });

  it.each([
    ["content", { content: text("mine") }, { content: text("theirs") }],
    ["title", { title: "Mine" }, { title: "Theirs" }],
  ])("never overwrites the same %s", async (_name, mine, theirs) => {
    const { fake, deps } = server();
    const session = new PageSession(fake.page, deps);
    session.edit(mine);
    fake.change(theirs);
    const saved = fake.page;
    expect(await session.flush()).toBe(false);
    expect(session.getState()).toMatchObject({ status: "conflict", ...mine });
    expect(session.getState().remote).toBe(saved);

    // Typing goes on, and is kept, but nothing is saved.
    session.edit({ content: text("mine, continued") });
    await jest.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(session.getState().status).toBe("conflict");
    expect(fake.page).toBe(saved);
    expect(draft()).toMatchObject({ content: text("mine, continued") });
  });

  it("shows their changes when there are no edits here, and never an older version", () => {
    const { fake, deps } = server();
    const session = new PageSession(fake.page, deps);
    const old = fake.page;
    fake.change({ title: "Theirs", content: text("theirs") });
    session.receive(fake.page);
    expect(session.getState()).toMatchObject({
      title: "Theirs",
      content: text("theirs"),
      version: 2,
      seed: 1,
    });
    session.receive(old);
    expect(session.getState().version).toBe(2);

    session.edit({ content: text("mine") });
    fake.change({ content: text("theirs again") });
    session.receive(fake.page);
    expect(session.getState()).toMatchObject({ content: text("mine"), version: 2 });
  });
});

describe("resolving a conflict", () => {
  async function conflict() {
    const { fake, deps } = server();
    const session = new PageSession(fake.page, deps);
    session.edit({ content: text("mine") });
    fake.change({ content: text("theirs") });
    await session.flush();
    return { fake, session };
  }

  it("can keep my version, as a separate history entry", async () => {
    const { fake, session } = await conflict();
    await session.keepMine();
    expect(fake.save).toHaveBeenLastCalledWith("page-1", {
      expected_version: 2,
      title: "Title",
      content: text("mine"),
      new_revision: true,
    });
    expect(session.getState()).toMatchObject({ status: "saved", remote: null, resolving: false });
    expect(draft()).toBeNull();
  });

  it("asks again if the page changes before my version is saved", async () => {
    const { fake, session } = await conflict();
    fake.change({ content: text("theirs again") });
    await session.keepMine();
    expect(session.getState()).toMatchObject({
      status: "conflict",
      content: text("mine"),
      resolving: false,
    });
    expect(session.getState().remote?.content).toEqual(text("theirs again"));
    expect(fake.page.content).toEqual(text("theirs again"));
  });

  it("can use the saved version, once mine is in the history", async () => {
    const { fake, session } = await conflict();
    fake.offline = true;
    await session.useSaved();
    expect(session.getState()).toMatchObject({
      status: "conflict",
      content: text("mine"),
      error: new Error("offline"),
    });
    expect(draft()).not.toBeNull();

    fake.offline = false;
    await session.useSaved();
    expect(fake.copies).toEqual([{ title: "Title", content: text("mine") }]);
    expect(session.getState()).toMatchObject({
      status: "saved",
      content: text("theirs"),
      version: 2,
      seed: 1,
      error: null,
    });
    expect(draft()).toBeNull();
  });
});

describe("opening and closing pages", () => {
  it("saves when the page closes, then forgets it", async () => {
    const { fake, deps } = server();
    const session = openSession(fake.page, deps);
    const close = session.acquire();
    session.edit({ content: text("mine") });
    close();
    await jest.advanceTimersByTimeAsync(0);
    expect(fake.page.content).toEqual(text("mine"));
    expect(findSession("page-1")).toBeUndefined();
  });

  it("keeps failed edits after closing, reports them, and warns before leaving", async () => {
    const { fake, deps } = server();
    const onFailedInBackground = jest.fn();
    fake.offline = true;
    const session = openSession(fake.page, { ...deps, onFailedInBackground });
    const close = session.acquire();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);

    session.edit({ content: text("mine") });
    close();
    await jest.advanceTimersByTimeAsync(0);
    expect(onFailedInBackground.mock.calls).toEqual([["Title"]]);
    expect(leave()).toBe(true);

    // Opening the page again (for example, after changing the language) shows the same edits.
    const reopened = openSession(pageOf(), deps);
    expect(reopened).toBe(session);
    expect(reopened.getState()).toMatchObject({ status: "failed", content: text("mine") });

    fake.offline = false;
    expect(await flushAllSessions()).toBe(true);
    expect(leave()).toBe(false);
  });

  it("stays open if it is closed and opened again at once, as React does in development", async () => {
    const { fake, deps } = server();
    const session = openSession(fake.page, deps);
    session.acquire()();
    session.acquire();
    await jest.advanceTimersByTimeAsync(0);
    expect(findSession("page-1")).toBe(session);
  });

  it("does not save a discarded page, even if a save was running", async () => {
    const { fake, deps } = server();
    fake.offline = true;
    const session = openSession(fake.page, deps);
    session.edit({ content: text("mine") });
    const saving = session.save();
    session.discard();
    await saving;
    expect(session.hasUnsavedEdits).toBe(false);
    expect(draft()).toBeNull();
    expect(findSession("page-1")).toBeUndefined();
  });
});

describe("drafts", () => {
  it("are kept per user, and cleared for everyone else", () => {
    const mine = draftStore("user-1");
    const theirs = draftStore("user-2");
    mine.write("p", { version: 1, title: "Mine" });
    theirs.write("p", { version: 1, title: "Theirs" });
    expect(mine.read("p")).toMatchObject({ title: "Mine" });
    clearDocDrafts("user-1");
    expect(theirs.read("p")).toBeNull();
    expect(mine.read("p")).not.toBeNull();
    clearDocDrafts();
    expect(mine.read("p")).toBeNull();
  });

  it("from another tab are not deleted when this tab saves", () => {
    const store = draftStore("user-1");
    store.write("p", { version: 1, title: "Mine" });
    const key = window.localStorage.key(0) as string;
    const other = { version: 1, title: "Other tab", writer: "other" };
    window.localStorage.setItem(key, JSON.stringify(other));
    store.clear("p");
    expect(store.read("p")).toEqual(other);
    window.localStorage.setItem(key, "not json");
    expect(store.read("p")).toBeNull();
  });
});

it("compares content whatever the order of its keys", () => {
  expect(sameContent({ type: "doc", content: [] }, { content: [], type: "doc" })).toBe(true);
  expect(sameContent(text("a"), text("b"))).toBe(false);
  expect(sameContent(null, text("a"))).toBe(false);
});
