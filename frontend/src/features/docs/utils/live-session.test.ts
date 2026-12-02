import * as Y from "yjs";

import { fromBase64, toBase64 } from "./base64";
import { clearDocDrafts, draftsOf, draftStore, hasDocDrafts } from "./doc-drafts";
import {
  findSession,
  LiveSession,
  openSession,
  type LiveSessionDeps,
  type LiveSocket,
} from "./live-session";

/** A stand-in for the server: it keeps one document, and confirms edits when told to. */
class FakeServer {
  doc = new Y.Doc();
  sockets: FakeSocket[] = [];
  canEdit = true;
  reachable = true;
  autoSave = true;

  open = (): LiveSocket => {
    const socket = new FakeSocket(this);
    this.sockets.push(socket);
    setTimeout(() => {
      if (this.reachable) socket.onopen?.();
      else socket.onclose?.({ code: 1006 });
    }, 0);
    return socket;
  };

  get socket(): FakeSocket {
    return this.sockets[this.sockets.length - 1];
  }

  text(): string {
    return this.doc.getText("title").toString();
  }
}

class FakeSocket implements LiveSocket {
  binaryType = "";
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  edits: number[] = [];
  closed = false;

  constructor(private readonly server: FakeServer) {}

  send(data: Uint8Array<ArrayBuffer>): void {
    if (this.closed) return;
    const body = data.slice(1);
    if (data[0] === 0) {
      this.status({ type: "access", role: "edit", can_edit: this.server.canEdit });
      const has = Y.encodeStateVector(this.server.doc);
      const length = new Uint8Array(4);
      new DataView(length.buffer).setUint32(0, has.length);
      this.push(0, length, has, Y.encodeStateAsUpdate(this.server.doc, body));
    } else if (data[0] === 1) {
      const number = new DataView(body.buffer).getUint32(0);
      this.edits.push(number);
      if (!this.server.canEdit) return;
      Y.applyUpdate(this.server.doc, body.slice(4));
      if (this.server.autoSave) this.status({ type: "saved", edit: number });
    }
  }

  push(type: number, ...parts: Uint8Array[]): void {
    const bytes = [type, ...parts.flatMap((part) => [...part])];
    this.onmessage?.({ data: new Uint8Array(bytes).buffer });
  }

  status(status: unknown): void {
    this.push(3, new TextEncoder().encode(JSON.stringify(status)));
  }

  close(): void {
    this.closed = true;
  }

  drop(code = 1006): void {
    this.closed = true;
    this.onclose?.({ code });
  }
}

function setup(server = new FakeServer(), patch: Partial<LiveSessionDeps> = {}) {
  const deps: LiveSessionDeps = {
    openSocket: server.open,
    userId: "user-1",
    drafts: draftStore("user-1"),
    ...patch,
  };
  return { server, deps };
}

const type = (session: LiveSession, text: string) => {
  const title = session.doc.getText("title");
  title.insert(title.length, text);
};
const settle = (ms = 1) => jest.advanceTimersByTimeAsync(ms);
const drafts = () => draftsOf("user-1", "page-1");

beforeEach(() => {
  jest.useFakeTimers();
  window.localStorage.clear();
});

afterEach(() => {
  findSession("page-1")?.discard();
  jest.useRealTimers();
});

describe("saving", () => {
  it("only says saved once the server confirms the edit is in its database", async () => {
    const { server, deps } = setup();
    server.autoSave = false;
    const session = new LiveSession("page-1", deps);
    expect(session.getState().status).toBe("connecting");
    await settle();
    expect(session.getState()).toMatchObject({ status: "saved", synced: true, canEdit: true });

    type(session, "Hello");
    await settle(400);
    // The server has the edit, but it is not in the database yet.
    expect(server.text()).toBe("Hello");
    expect(session.getState().status).toBe("saving");
    expect(drafts()).toHaveLength(1);

    server.socket.status({ type: "save_failed" });
    expect(session.getState().status).toBe("failed");
    server.socket.status({ type: "saved", edit: server.socket.edits.at(-1) });
    expect(session.getState()).toMatchObject({ status: "saved", hasUnsavedEdits: false });
    expect(drafts()).toHaveLength(0);
    session.discard();
  });

  it("keeps newer edits unsaved when only an older one is confirmed", async () => {
    const { server, deps } = setup();
    server.autoSave = false;
    const session = new LiveSession("page-1", deps);
    await settle();
    type(session, "a");
    const first = server.socket.edits.at(-1);
    type(session, "b");
    server.socket.status({ type: "saved", edit: first });
    expect(session.getState().hasUnsavedEdits).toBe(true);
    server.socket.status({ type: "saved", edit: server.socket.edits.at(-1) });
    expect(session.getState().hasUnsavedEdits).toBe(false);
    session.discard();
  });
});

describe("reconnecting", () => {
  it("merges edits made offline with other people's, including deletions", async () => {
    const { server, deps } = setup();
    server.doc.getText("title").insert(0, "old ");
    const session = new LiveSession("page-1", deps);
    await settle();
    server.reachable = false;
    server.socket.drop();
    expect(session.getState().status).toBe("offline");

    session.doc.getText("title").delete(0, 4);
    type(session, "mine");
    server.doc.getText("title").insert(4, "theirs ");
    await settle(400);
    expect(drafts()).toHaveLength(1);

    server.reachable = true;
    await settle(30_000);
    expect(server.text()).toBe(session.title);
    expect(server.text()).toContain("mine");
    expect(server.text()).toContain("theirs");
    expect(server.text()).not.toContain("old");
    expect(session.getState().status).toBe("saved");
    expect(drafts()).toHaveLength(0);
    session.discard();
  });

  it("gives up on a connection that stops confirming edits, and sends them again", async () => {
    const { server, deps } = setup();
    const session = new LiveSession("page-1", deps);
    await settle();
    server.autoSave = false;
    const dead = server.socket;
    type(session, "x");
    await settle(15_000);
    expect(dead.closed).toBe(true);
    server.autoSave = true;
    await settle(5_000);
    expect(server.socket).not.toBe(dead);
    expect(session.getState().status).toBe("saved");
    session.discard();
  });

  it("restores edits after a reload, from this tab or a closed one", async () => {
    const { server, deps } = setup();
    const before = new LiveSession("page-1", deps);
    await settle();
    server.reachable = false;
    server.socket.drop();
    type(before, "unsaved");
    before.storeDraft();
    // As if it came from another tab, which has since been closed.
    const [{ key }] = drafts();
    const value = window.localStorage.getItem(key) as string;
    window.localStorage.removeItem(key);
    window.localStorage.setItem(key.replace(/[^:]+$/, "other-tab"), value);

    server.reachable = true;
    const after = new LiveSession("page-1", deps);
    await settle(10);
    expect(after.title).toBe("unsaved");
    expect(server.text()).toBe("unsaved");
    expect(after.getState().status).toBe("saved");
    expect(drafts()).toHaveLength(0);

    // A draft that was saved after all changes nothing.
    window.localStorage.setItem(key, value);
    const again = new LiveSession("page-1", deps);
    await settle(10);
    expect(again.title).toBe("unsaved");
    expect(drafts()).toHaveLength(0);
    [after, again].forEach((session) => session.discard());
  });
});

describe("access", () => {
  it.each([
    [4401, "signedOut"],
    [4404, "noAccess"],
    [4426, "reloadApp"],
  ])("stops after close code %i, and keeps the edits in this browser", async (code, reason) => {
    const { server, deps } = setup();
    server.autoSave = false;
    const session = new LiveSession("page-1", deps);
    await settle();
    type(session, "keep me");
    server.socket.drop(code);
    expect(session.getState()).toMatchObject({ status: "blocked", closed: reason });
    await settle(60_000);
    expect(server.sockets).toHaveLength(1);
    expect(drafts()[0].draft).toMatchObject({ title: "keep me" });
    expect(await session.flush()).toBe(false);
  });

  it("does not send edits while editing is not allowed, and sends them when it is again", async () => {
    const { server, deps } = setup();
    const session = new LiveSession("page-1", deps);
    await settle();
    server.canEdit = false;
    server.socket.status({ type: "access", role: "edit", can_edit: false });
    const sent = server.socket.edits.length;
    type(session, "later");
    expect(session.getState().status).toBe("blocked");
    expect(server.socket.edits).toHaveLength(sent);

    server.canEdit = true;
    server.socket.status({ type: "access", role: "edit", can_edit: true });
    expect(server.text()).toBe("later");
    expect(session.getState().status).toBe("saved");
    session.discard();
  });

  it("shows other people with the names from the server, but not this tab", async () => {
    const { server, deps } = setup();
    const session = new LiveSession("page-1", deps);
    await settle();
    const person = (id: number, name: string) => ({
      id,
      user_id: name,
      name,
      can_edit: true,
      cursor: null,
    });
    const show = (people: unknown[]) =>
      server.socket.push(2, new TextEncoder().encode(JSON.stringify({ you: 1, people })));
    const onChange = jest.fn();
    session.awareness.on("change", onChange);
    show([person(1, "Me"), person(2, "Ann")]);
    expect(session.getState().people.map((item) => item.name)).toEqual(["Me", "Ann"]);
    expect(session.awareness.getStates().get(-2)).toMatchObject({ user: { name: "Ann" } });
    expect(session.awareness.getStates().has(-1)).toBe(false);
    show([person(1, "Me")]);
    expect(session.awareness.getStates().has(-2)).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
    server.socket.drop();
    expect(session.getState().people).toEqual([]);
    session.discard();
  });
});

describe("opening and closing pages", () => {
  it("closes once everything is saved", async () => {
    const { server, deps } = setup();
    const session = openSession("page-1", deps);
    const close = session.acquire();
    await settle();
    expect(openSession("page-1", deps)).toBe(session);
    type(session, "x");
    close();
    await settle();
    expect(server.text()).toBe("x");
    expect(server.socket.closed).toBe(true);
    expect(findSession("page-1")).toBeUndefined();
  });

  it("stays open if it is closed and opened again at once, as React does in development", async () => {
    const { server, deps } = setup();
    const session = openSession("page-1", deps);
    session.acquire()();
    session.acquire();
    await settle(10);
    expect(findSession("page-1")).toBe(session);
    expect(server.socket.closed).toBe(false);
  });

  it("keeps trying after closing, reports it, and warns before leaving", async () => {
    const onFailedInBackground = jest.fn();
    const { server, deps } = setup(new FakeServer(), { onFailedInBackground });
    const session = openSession("page-1", deps);
    const close = session.acquire();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await settle();
    expect(leave()).toBe(false);
    server.reachable = false;
    server.socket.drop();
    type(session, "mine");
    close();
    expect(leave()).toBe(true);
    await settle(7_000);
    expect(onFailedInBackground.mock.calls).toEqual([["mine"]]);

    server.reachable = true;
    await settle(60_000);
    expect(server.text()).toBe("mine");
    expect(leave()).toBe(false);
    expect(findSession("page-1")).toBeUndefined();
  });
});

describe("drafts", () => {
  it("are kept per user, and cleared for everyone else", () => {
    const draft = { update: "AAA=", title: "T", content: null };
    draftStore("user-1").write("p", draft);
    draftStore("user-2").write("p", draft);
    clearDocDrafts("user-1");
    expect(draftsOf("user-2", "p")).toEqual([]);
    expect(draftsOf("user-1", "p")).toHaveLength(1);
    expect(hasDocDrafts()).toBe(true);
    clearDocDrafts();
    expect(hasDocDrafts()).toBe(false);
  });

  it("from before live editing can still be found", () => {
    const old = { version: 3, title: "Old", content: null, writer: "x" };
    window.localStorage.setItem("task-management-doc-draft:user-1:page-1", JSON.stringify(old));
    expect(draftStore("user-1").readOld("page-1")).toMatchObject({ version: 3, title: "Old" });
    expect(drafts()).toEqual([]);
  });
});

it("converts bytes to text and back, however many there are", () => {
  const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index % 256);
  expect(fromBase64(toBase64(bytes))).toEqual(bytes);
});
