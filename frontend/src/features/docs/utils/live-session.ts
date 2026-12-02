import { yXmlFragmentToProsemirrorJSON } from "y-prosemirror";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import type { TiptapJSON } from "@/features/board/types";

import type { DocRole } from "../types";
import { fromBase64, toBase64 } from "./base64";
import { draftsOf, removeDraft, type DraftStore } from "./doc-drafts";
import { openSessions } from "./open-sessions";

// The messages are described in the backend's doc_live.py.
const HELLO = 0;
const SYNC = 0;
const EDIT = 1;
const PRESENCE = 2;
const STATUS = 3;

const CLOSE_REASONS: Record<number, CloseReason> = {
  4401: "signedOut",
  4403: "badOrigin",
  4404: "noAccess",
  4413: "tooLarge",
  4426: "reloadApp",
};

const DRAFT_DELAY_MS = 300;
const CURSOR_DELAY_MS = 80;
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 15_000;
/** Edits the server has not confirmed for this long mean the connection is probably dead. */
const CONFIRM_TIMEOUT_MS = 15_000;

/** Why the connection will not be tried again. */
export type CloseReason = "signedOut" | "badOrigin" | "noAccess" | "tooLarge" | "reloadApp";

/**
 * - connecting: the page has not loaded yet
 * - saved: every edit is in the server's database
 * - saving: some edits are not confirmed yet
 * - offline: disconnected, and trying again
 * - failed: the server cannot save, and keeps trying
 * - blocked: edits cannot be saved (see `closed` and `canEdit`)
 */
export type LiveStatus = "connecting" | "saved" | "saving" | "offline" | "failed" | "blocked";

export interface LivePerson {
  id: number;
  user_id: string;
  name: string;
  can_edit: boolean;
}

export interface LiveState {
  status: LiveStatus;
  /** The page's content has loaded. */
  synced: boolean;
  role: DocRole | null;
  canEdit: boolean;
  hasUnsavedEdits: boolean;
  closed: CloseReason | null;
  /** Everyone here, including this tab. */
  people: LivePerson[];
  you: number | null;
}

/** The parts of WebSocket that are used, so tests can replace it. */
export interface LiveSocket {
  binaryType: string;
  readyState: number;
  send: (data: Uint8Array<ArrayBuffer>) => void;
  close: () => void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
}

export interface LiveSessionDeps {
  openSocket: (pageId: string) => LiveSocket;
  userId: string;
  drafts: DraftStore;
  /** Edits were saved. Also called when someone else's edits arrive. */
  onChanged?: (pageId: string) => void;
  /** Edits were still not saved some time after the page was closed. */
  onFailedInBackground?: (title: string) => void;
}

function message(type: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(1 + parts.reduce((sum, part) => sum + part.length, 0));
  result[0] = type;
  let at = 1;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}

function editNumber(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

interface RemotePerson extends LivePerson {
  cursor: unknown;
}

/**
 * One page's shared document, its connection to the server, and its unsaved edits.
 *
 * It lives outside React, so closing the page or changing the language never loses edits. Each edit
 * is numbered, and stays in `unsaved` (and in this browser's storage) until the server says that
 * number is in its database. After a disconnection, both sides send what the other is missing.
 */
export class LiveSession {
  readonly doc = new Y.Doc();
  /** For the cursors in the editor. Other people's come from the server, not from each other. */
  readonly awareness = new Awareness(this.doc);
  private state: LiveState = {
    status: "connecting",
    synced: false,
    role: null,
    canEdit: false,
    hasUnsavedEdits: false,
    closed: null,
    people: [],
    you: null,
  };
  private socket: LiveSocket | null = null;
  /** This connection has exchanged what each side was missing. */
  private connectionSynced = false;
  private serverFailed = false;
  private lastEdit = 0;
  private unsaved: { number: number; update: Uint8Array }[] = [];
  private readonly listeners = new Set<() => void>();
  private reconnectDelay = RECONNECT_MIN_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorTimer: ReturnType<typeof setTimeout> | null = null;
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;
  private remoteIds: number[] = [];
  private users = 0;
  /** Set when it is opened by a synced block instead of a page. */
  isSyncedBlock = false;
  private destroyed = false;

  constructor(
    readonly pageId: string,
    private readonly deps: LiveSessionDeps,
  ) {
    this.doc.on("update", this.onDocUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);
    this.connect();
  }

  // Reading

  getState = (): LiveState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get content(): Y.XmlFragment {
    return this.doc.getXmlFragment("content");
  }

  get title(): string {
    return this.doc.getText("title").toString();
  }

  contentJSON(): TiptapJSON {
    return yXmlFragmentToProsemirrorJSON(this.content) as TiptapJSON;
  }

  private update(patch: Partial<LiveState> = {}): void {
    const next = { ...this.state, ...patch, hasUnsavedEdits: this.unsaved.length > 0 };
    next.status = this.statusOf(next);
    this.state = next;
    this.listeners.forEach((listener) => listener());
  }

  private statusOf(state: LiveState): LiveStatus {
    if (state.closed) return "blocked";
    if (!state.synced) return "connecting";
    if (!this.connectionSynced) return "offline";
    if (!state.hasUnsavedEdits) return "saved";
    if (!state.canEdit) return "blocked";
    return this.serverFailed ? "failed" : "saving";
  }

  // Connecting

  private connect(): void {
    if (this.destroyed || this.state.closed || this.socket) return;
    this.clearReconnect();
    const socket = this.deps.openSocket(this.pageId);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onopen = () => socket.send(message(HELLO, Y.encodeStateVector(this.doc)));
    socket.onmessage = ({ data }) => {
      if (this.socket === socket && data instanceof ArrayBuffer) this.receive(new Uint8Array(data));
    };
    socket.onclose = ({ code }) => {
      if (this.socket !== socket) return;
      this.disconnected();
      const closed = CLOSE_REASONS[code];
      if (closed) {
        this.update({ closed });
        return;
      }
      this.update();
      this.scheduleReconnect();
    };
  }

  private disconnected(): void {
    this.socket = null;
    this.connectionSynced = false;
    this.serverFailed = false;
    this.clearConfirm();
    this.showPeople([], null);
  }

  private scheduleReconnect(): void {
    if (this.destroyed) return;
    // A random part, so that everyone does not reconnect at once after a restart.
    const delay = this.reconnectDelay * (0.5 + Math.random());
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  /** Try now instead of waiting, for example when the network is back. */
  reconnectNow = (): void => {
    if (this.socket && this.connectionSynced) return;
    this.reconnectDelay = RECONNECT_MIN_MS;
    if (!this.socket) this.connect();
  };

  /** Drop a connection that is probably dead. Browsers can take minutes to notice. */
  dropConnection = (): void => {
    const { socket } = this;
    if (!socket) return;
    this.disconnected();
    socket.close();
    this.update();
    this.scheduleReconnect();
  };

  // Receiving

  private receive(data: Uint8Array): void {
    const body = data.subarray(1);
    switch (data[0]) {
      case SYNC:
        this.sync(body);
        break;
      case EDIT:
        Y.applyUpdate(this.doc, body, this);
        this.deps.onChanged?.(this.pageId);
        break;
      case PRESENCE: {
        const { you, people } = JSON.parse(new TextDecoder().decode(body)) as {
          you: number;
          people: RemotePerson[];
        };
        this.showPeople(people, you);
        this.update();
        break;
      }
      case STATUS:
        this.receiveStatus(JSON.parse(new TextDecoder().decode(body)) as StatusMessage);
        break;
    }
  }

  private sync(body: Uint8Array): void {
    const length = new DataView(body.buffer, body.byteOffset).getUint32(0);
    const serverHas = body.slice(4, 4 + length);
    Y.applyUpdate(this.doc, body.subarray(4 + length), this);
    this.connectionSynced = true;
    this.reconnectDelay = RECONNECT_MIN_MS;
    // Edits from closed tabs, or from before a reload. New ones are then in `unsaved`.
    this.applyDrafts();

    // Also sent without unsaved edits: this browser can have someone else's edits that a server
    // lost by stopping suddenly. The server ignores anything it already has.
    if (this.state.canEdit) {
      const missing = Y.encodeStateAsUpdate(this.doc, serverHas);
      const number = this.nextEdit();
      if (this.unsaved.length) this.unsaved = [{ number, update: this.unsavedUpdate() }];
      this.sendEdit(number, missing);
    }
    this.update({ synced: true });
    this.sendCursor();
  }

  private applyDrafts(): void {
    for (const { key, draft } of draftsOf(this.deps.userId, this.pageId)) {
      try {
        Y.applyUpdate(this.doc, fromBase64(draft.update), "draft");
      } catch {
        // It cannot be read. Keep it: it also has a readable copy of the page.
        continue;
      }
      // It builds on edits that are missing here, so it cannot be used yet.
      if (this.doc.store.pendingStructs ?? this.doc.store.pendingDs) continue;
      // This tab stores its own copy of any edits that are still unsaved, before deleting this one.
      if (this.unsaved.length && !this.storeDraft()) continue;
      if (!this.unsaved.length || key !== this.deps.drafts.key(this.pageId)) removeDraft(key);
    }
    if (this.unsaved.length) this.storeDraft();
  }

  private receiveStatus(status: StatusMessage): void {
    if (status.type === "saved") {
      this.serverFailed = false;
      const before = this.unsaved.length;
      this.unsaved = this.unsaved.filter((edit) => edit.number > status.edit);
      this.clearConfirm();
      if (this.unsaved.length) {
        this.scheduleDraft();
        this.expectConfirmation();
      } else {
        this.clearDraft();
        if (before) this.deps.onChanged?.(this.pageId);
      }
      this.update();
    } else if (status.type === "save_failed") {
      this.serverFailed = true;
      this.update();
    } else {
      const couldEdit = this.state.canEdit;
      this.update({ role: status.role, canEdit: status.can_edit });
      // Edits from while editing was not allowed, such as while the page was protected.
      if (!couldEdit && status.can_edit && this.connectionSynced && this.unsaved.length) {
        const number = this.nextEdit();
        const update = this.unsavedUpdate();
        this.unsaved = [{ number, update }];
        this.sendEdit(number, update);
      }
    }
  }

  // Editing

  private nextEdit(): number {
    this.lastEdit += 1;
    return this.lastEdit;
  }

  private unsavedUpdate(): Uint8Array {
    return Y.mergeUpdates(this.unsaved.map((edit) => edit.update));
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === this) return;
    const number = this.nextEdit();
    this.unsaved.push({ number, update });
    this.scheduleDraft();
    // Edits made while syncing are sent together at the end of it.
    if (this.connectionSynced && this.state.canEdit && origin !== "draft") {
      this.sendEdit(number, update);
    }
    this.update();
  };

  private sendEdit(number: number, update: Uint8Array): void {
    this.socket?.send(message(EDIT, editNumber(number), update));
    if (this.unsaved.length) this.expectConfirmation();
  }

  private expectConfirmation(): void {
    if (this.confirmTimer !== null) return;
    this.confirmTimer = setTimeout(() => {
      this.confirmTimer = null;
      // If the server says it cannot save, it is there, and it keeps trying.
      if (this.unsaved.length && !this.serverFailed && this.state.canEdit) this.dropConnection();
    }, CONFIRM_TIMEOUT_MS);
  }

  private clearConfirm(): void {
    if (this.confirmTimer !== null) clearTimeout(this.confirmTimer);
    this.confirmTimer = null;
  }

  // Keeping unsaved edits in this browser

  private scheduleDraft(): void {
    if (this.draftTimer !== null) return;
    this.draftTimer = setTimeout(() => this.storeDraft(), DRAFT_DELAY_MS);
  }

  /** Keeps the unsaved edits in this browser now. False if it could not. */
  storeDraft(): boolean {
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    if (!this.unsaved.length) return true;
    return this.deps.drafts.write(this.pageId, {
      update: toBase64(this.unsavedUpdate()),
      title: this.title,
      content: this.contentJSON(),
    });
  }

  private clearDraft(): void {
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    this.deps.drafts.clear(this.pageId);
  }

  /** Waits until everything is saved. False if it still is not after `timeoutMs`. */
  flush(timeoutMs = 6000): Promise<boolean> {
    if (!this.unsaved.length) return Promise.resolve(true);
    this.storeDraft();
    this.reconnectNow();
    return new Promise((resolve) => {
      const finish = (saved: boolean) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(saved);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      const unsubscribe = this.subscribe(() => {
        if (!this.unsaved.length) finish(true);
        else if (this.state.closed) finish(false);
      });
      if (this.state.closed) finish(false);
    });
  }

  // Cursors

  private onAwarenessUpdate = (_changes: unknown, origin: unknown): void => {
    if (origin !== "local" || this.cursorTimer !== null) return;
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = null;
      this.sendCursor();
    }, CURSOR_DELAY_MS);
  };

  private sendCursor(): void {
    if (!this.connectionSynced) return;
    const cursor: unknown = this.awareness.getLocalState()?.cursor ?? null;
    this.socket?.send(message(PRESENCE, new TextEncoder().encode(JSON.stringify(cursor))));
  }

  private showPeople(people: RemotePerson[], you: number | null): void {
    this.state = {
      ...this.state,
      you,
      people: people.map(({ id, user_id, name, can_edit }) => ({ id, user_id, name, can_edit })),
    };
    // Yjs uses positive ids, so negative ones are never the same as this tab's own.
    const others = people.filter((person) => person.id !== you);
    const ids = others.map((person) => -person.id);
    const before = new Set(this.remoteIds);
    for (const person of others) {
      this.awareness.states.set(-person.id, {
        user: { name: person.name, color: personColor(person.user_id) },
        cursor: person.cursor,
      });
    }
    const removed = this.remoteIds.filter((id) => !ids.includes(id));
    removed.forEach((id) => this.awareness.states.delete(id));
    this.remoteIds = ids;
    const changes = {
      added: ids.filter((id) => !before.has(id)),
      updated: ids.filter((id) => before.has(id)),
      removed,
    };
    this.awareness.emit("change", [changes, "server"]);
    this.awareness.emit("update", [changes, "server"]);
  }

  // Opening and closing

  /** Call when the page opens, and call the result when it closes. Closing waits for edits to save. */
  acquire(): () => void {
    this.users += 1;
    openSessions.set(this.pageId, this);
    listenForLeaving();
    return () => {
      this.users -= 1;
      if (this.users > 0) return;
      this.awareness.setLocalStateField("cursor", null);
      void this.closeWhenSaved();
    };
  }

  private async closeWhenSaved(): Promise<void> {
    let saved = await this.flush();
    if (this.users > 0 || this.destroyed) return;
    if (!saved) this.deps.onFailedInBackground?.(this.title);
    // Keep trying for as long as the app is open.
    while (!saved && !this.state.closed) {
      saved = await this.flush(60_000);
      if (this.users > 0 || this.destroyed) return;
    }
    // If the connection is closed for good, the edits stay in this browser's storage.
    if (saved) this.destroy();
  }

  /** Throws away the edits, for example because the page was deleted. */
  discard(): void {
    this.unsaved = [];
    this.destroy();
    this.clearDraft();
  }

  private destroy(): void {
    this.destroyed = true;
    this.clearReconnect();
    this.clearConfirm();
    if (this.cursorTimer !== null) clearTimeout(this.cursorTimer);
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.doc.off("update", this.onDocUpdate);
    const { socket } = this;
    this.socket = null;
    socket?.close();
    this.awareness.destroy();
    if (openSessions.get(this.pageId) === this) openSessions.delete(this.pageId);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }
}

type StatusMessage =
  | { type: "saved"; edit: number }
  | { type: "save_failed" }
  | { type: "access"; role: DocRole; can_edit: boolean };

const PERSON_COLORS = [
  "#0f766e",
  "#1d4ed8",
  "#7c3aed",
  "#be185d",
  "#b45309",
  "#15803d",
  "#b91c1c",
  "#0e7490",
];

/** The same person always gets the same colour. White text is readable on all of them. */
export function personColor(userId: string): string {
  let hash = 0;
  for (const character of userId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return PERSON_COLORS[hash % PERSON_COLORS.length];
}

/** The page's session, or a new one. */
export function openSession(pageId: string, deps: LiveSessionDeps): LiveSession {
  const existing = openSessions.get(pageId);
  if (existing && !existing.isDestroyed && !existing.getState().closed) return existing;
  // A session that was closed for good can be tried again, for example after signing in.
  existing?.storeDraft();
  const session = new LiveSession(pageId, deps);
  openSessions.set(pageId, session);
  return session;
}

export function findSession(pageId: string): LiveSession | undefined {
  return openSessions.get(pageId);
}

export function openLiveSocket(apiUrl: string, formatVersion: number) {
  return (pageId: string): LiveSocket => {
    const url = `${apiUrl.replace(/^http/, "ws")}/api/v1/live/doc-pages/${pageId}`;
    return new WebSocket(`${url}?format=${formatVersion}`) as unknown as LiveSocket;
  };
}

let listening = false;

function listenForLeaving(): void {
  if (listening) return;
  listening = true;
  const all = () => [...openSessions.values()];
  window.addEventListener("beforeunload", (event) => {
    const unsafe = all().filter((session) => {
      const { hasUnsavedEdits, closed } = session.getState();
      const stored = session.storeDraft();
      // Staying would not help a page that cannot be saved, if its edits are kept in this browser.
      return hasUnsavedEdits && !(closed && stored);
    });
    if (!unsafe.length) return;
    event.preventDefault();
    // Chrome before version 119 only asks when this is set.
    event.returnValue = "";
  });
  // Switching tabs or apps may be the last chance, especially on phones.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") all().forEach((session) => session.storeDraft());
    else all().forEach((session) => session.reconnectNow());
  });
  window.addEventListener("online", () => all().forEach((session) => session.reconnectNow()));
  window.addEventListener("offline", () => all().forEach((session) => session.dropConnection()));
}
