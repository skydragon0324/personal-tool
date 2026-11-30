import type { TiptapJSON } from "@/features/board/types";

import type { DocPage, DocPageUpdate } from "../types";
import type { DraftStore } from "./doc-drafts";

export const AUTOSAVE_DELAY_MS = 1200;
/** How many times one save adjusts to other people's changes before giving up. */
const MAX_ATTEMPTS = 3;

export type SaveStatus = "saved" | "unsaved" | "saving" | "failed" | "conflict";

export interface PageSessionState {
  status: SaveStatus;
  title: string;
  content: TiptapJSON | null;
  /** The saved version the edits are based on. */
  version: number;
  /** Changes when the content is replaced from outside the editor, which must then start again. */
  seed: number;
  /** Why the last save, or choice between two versions, failed. */
  error: unknown;
  /** During a conflict, the version saved by someone else (or in another tab). */
  remote: DocPage | null;
  /** A conflict choice is being carried out, so the page must not be edited. */
  resolving: boolean;
}

export interface PageSessionDeps {
  save: (pageId: string, payload: DocPageUpdate) => Promise<DocPage>;
  load: (pageId: string) => Promise<DocPage>;
  /** Adds edits to the page's history without changing the page. */
  keepCopy: (pageId: string, copy: { title: string; content: TiptapJSON | null }) => Promise<unknown>;
  /** True when a save was refused because the page had changed. */
  isConflict: (error: unknown) => boolean;
  drafts: DraftStore;
  onSaved?: (page: DocPage) => void;
  /** A save failed, or found a conflict, after the page was closed. */
  onFailedInBackground?: (title: string) => void;
}

/** JSON with sorted keys: the database does not keep their order. */
function canonical(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export function sameContent(a: TiptapJSON | null, b: TiptapJSON | null): boolean {
  return a === b || canonical(a) === canonical(b);
}

/**
 * The edits to one page, and saving them.
 *
 * It lives outside React, so closing the page or changing the language never loses edits. Only one
 * save runs at a time. Each says which version it is based on, so the server refuses it if the page
 * has changed. Then, if one side changed only the title and the other only the content, both are
 * kept. Otherwise this is a conflict: nothing more is saved until the user chooses a version, and
 * the other one is kept in the page's history.
 */
export class PageSession {
  readonly pageId: string;
  private state: PageSessionState;
  private base: { version: number; title: string; content: TiptapJSON | null };
  /** Counts content edits. The content is unsaved while these two differ. */
  private contentEdits = 0;
  private savedContentEdits = 0;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private users = 0;
  private discarded = false;

  constructor(
    page: DocPage,
    private readonly deps: PageSessionDeps,
  ) {
    this.pageId = page.id;
    this.base = { version: page.version, title: page.title, content: page.content };
    this.state = {
      status: "saved",
      title: page.title,
      content: page.content,
      version: page.version,
      seed: 0,
      error: null,
      remote: null,
      resolving: false,
    };
    this.restoreDraft(page);
  }

  private restoreDraft(page: DocPage): void {
    const draft = this.deps.drafts.read(page.id);
    if (!draft) return;
    const title = draft.title ?? page.title;
    const content = draft.content === undefined ? page.content : draft.content;
    const contentDiffers = !sameContent(content, page.content);
    if (title === page.title && !contentDiffers) {
      // It was saved after all.
      this.deps.drafts.clear(page.id, true);
      return;
    }
    if (contentDiffers) this.contentEdits += 1;
    const changedSince = draft.version !== page.version;
    this.state = {
      ...this.state,
      title,
      content,
      status: changedSince ? "conflict" : "unsaved",
      remote: changedSince ? page : null,
    };
  }

  // Reading

  getState = (): PageSessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get hasUnsavedEdits(): boolean {
    return !this.discarded && (this.contentIsDirty || this.titleIsDirty);
  }

  /** The title as last saved. */
  get savedTitle(): string {
    return this.base.title;
  }

  private get contentIsDirty(): boolean {
    return this.contentEdits !== this.savedContentEdits;
  }

  /** A page always has a title, so an empty one is not saved. */
  private get titleToSave(): string {
    return this.state.title.trim() || this.base.title;
  }

  private get titleIsDirty(): boolean {
    return this.titleToSave !== this.base.title;
  }

  private update(patch: Partial<PageSessionState>): void {
    this.state = { ...this.state, ...patch, version: this.base.version };
    this.listeners.forEach((listener) => listener());
  }

  // Editing

  edit(patch: { title?: string; content?: TiptapJSON }): void {
    if (this.discarded || this.state.resolving) return;
    if (patch.content !== undefined) this.contentEdits += 1;
    const { status } = this.state;
    const waiting = status === "saving" || status === "conflict";
    this.update({ ...patch, ...(waiting ? {} : { status: "unsaved", error: null }) });
    if (waiting) {
      this.storeDraft();
      return;
    }
    if (this.hasUnsavedEdits) {
      this.storeDraft();
      this.schedule();
    } else {
      // For example, a title that was changed back.
      this.markSaved();
    }
  }

  private storeDraft(): void {
    this.deps.drafts.write(this.pageId, {
      version: this.base.version,
      ...(this.titleIsDirty ? { title: this.titleToSave } : {}),
      ...(this.contentIsDirty ? { content: this.state.content } : {}),
    });
  }

  private markSaved(): void {
    this.cancelTimer();
    this.deps.drafts.clear(this.pageId);
    this.update({ status: "saved", error: null, remote: null });
  }

  private schedule(): void {
    this.cancelTimer();
    this.timer = setTimeout(() => void this.save(), AUTOSAVE_DELAY_MS);
  }

  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  // Saving

  /** Saves now. Edits made while a save is running are saved after it. */
  save(): Promise<void> {
    this.cancelTimer();
    if (this.running) return this.running;
    if (this.discarded || this.state.status === "conflict") return Promise.resolve();
    if (!this.hasUnsavedEdits) {
      if (this.state.status !== "saved") this.markSaved();
      return Promise.resolve();
    }
    return this.run(() => this.attemptSave());
  }

  /** Saves everything, including edits made meanwhile. False if something is still unsaved. */
  async flush(): Promise<boolean> {
    // Otherwise start saving at once: the browser may be about to close the page.
    if (this.running) await this.running;
    while (this.hasUnsavedEdits && this.state.status !== "conflict") {
      await this.save();
      if (this.getState().status === "failed") break;
    }
    return !this.hasUnsavedEdits;
  }

  private run(action: () => Promise<void>): Promise<void> {
    this.update({ status: "saving", error: null });
    const running = action().finally(() => {
      this.running = null;
      const { status } = this.state;
      if (this.users === 0 && !this.discarded && (status === "failed" || status === "conflict")) {
        this.deps.onFailedInBackground?.(this.titleToSave);
      }
    });
    this.running = running;
    return running;
  }

  private async attemptSave(): Promise<void> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const edits = this.contentEdits;
      const { content } = this.state;
      const title = this.titleToSave;
      const sendContent = this.contentIsDirty;
      const sendTitle = this.titleIsDirty;
      if (!sendContent && !sendTitle) {
        this.markSaved();
        return;
      }
      try {
        const page = await this.deps.save(this.pageId, {
          expected_version: this.base.version,
          ...(sendTitle ? { title } : {}),
          ...(sendContent ? { content } : {}),
        });
        this.finishSave(page, sendContent ? { content, edits } : null);
        return;
      } catch (error) {
        lastError = error;
        if (!this.deps.isConflict(error)) break;
      }
      let remote: DocPage;
      try {
        remote = await this.deps.load(this.pageId);
      } catch (error) {
        lastError = error;
        break;
      }
      if (this.discarded) return;
      if (!this.rebase(remote)) {
        this.storeDraft();
        this.update({ status: "conflict", remote });
        return;
      }
    }
    if (this.discarded) return;
    this.storeDraft();
    this.update({ status: "failed", error: lastError });
  }

  private finishSave(
    page: DocPage,
    sent: { content: TiptapJSON | null; edits: number } | null,
  ): void {
    if (this.discarded) return;
    if (sent) this.savedContentEdits = sent.edits;
    this.base = {
      version: page.version,
      title: page.title,
      content: sent ? sent.content : this.base.content,
    };
    if (this.hasUnsavedEdits) {
      this.storeDraft();
      this.update({ status: "unsaved", remote: null, error: null });
      this.schedule();
    } else {
      this.markSaved();
    }
    this.deps.onSaved?.(page);
  }

  /**
   * Bases the edits on `remote`, taking its title or content where they were not edited here.
   * Returns false, changing nothing, if both sides changed the same one.
   */
  private rebase(remote: DocPage): boolean {
    const title = this.titleToSave;
    const titleWasDirty = this.titleIsDirty;
    const remoteContentChanged = !sameContent(remote.content, this.base.content);
    // The same content: usually our own save, whose reply was lost.
    const alreadySaved = this.contentIsDirty && sameContent(remote.content, this.state.content);
    if (this.contentIsDirty && remoteContentChanged && !alreadySaved) return false;
    if (titleWasDirty && remote.title !== this.base.title && remote.title !== title) return false;

    if (alreadySaved) this.savedContentEdits = this.contentEdits;
    const replaceContent =
      !this.contentIsDirty && !sameContent(remote.content, this.state.content);
    this.base = { version: remote.version, title: remote.title, content: remote.content };
    this.update({
      ...(titleWasDirty ? {} : { title: remote.title }),
      ...(replaceContent ? { content: remote.content, seed: this.state.seed + 1 } : {}),
    });
    return true;
  }

  /** Takes a newer saved version if there are no edits here. Otherwise, the next save handles it. */
  receive(remote: DocPage): void {
    if (this.discarded || this.running || remote.version <= this.base.version) return;
    if (this.state.status === "conflict") {
      if (!this.state.remote || remote.version > this.state.remote.version) this.update({ remote });
      return;
    }
    if (!this.hasUnsavedEdits) this.rebase(remote);
  }

  // Resolving a conflict

  /** Replaces the saved version with these edits. The replaced version stays in the history. */
  async keepMine(): Promise<void> {
    const { remote, status } = this.state;
    if (status !== "conflict" || !remote || this.running) return;
    await this.resolve(async () => {
      const edits = this.contentEdits;
      const { content } = this.state;
      try {
        const page = await this.deps.save(this.pageId, {
          expected_version: remote.version,
          title: this.state.title.trim() || remote.title,
          content,
          new_revision: true,
        });
        this.finishSave(page, { content, edits });
      } catch (error) {
        if (!this.deps.isConflict(error)) throw error;
        // Changed again in the meantime. Show that version and let the user choose again.
        this.update({ status: "conflict", remote: await this.deps.load(this.pageId) });
      }
    });
  }

  /** Uses the saved version, once these edits have been added to the history. */
  async useSaved(): Promise<void> {
    if (this.state.status !== "conflict" || this.running) return;
    await this.resolve(async () => {
      await this.deps.keepCopy(this.pageId, {
        title: this.titleToSave,
        content: this.state.content,
      });
      const latest = await this.deps.load(this.pageId);
      if (this.discarded) return;
      this.savedContentEdits = this.contentEdits;
      this.base = { version: latest.version, title: latest.title, content: latest.content };
      this.update({ title: latest.title, content: latest.content, seed: this.state.seed + 1 });
      this.deps.drafts.clear(this.pageId, true);
      this.markSaved();
      this.deps.onSaved?.(latest);
    });
  }

  private async resolve(action: () => Promise<void>): Promise<void> {
    this.cancelTimer();
    await this.run(async () => {
      this.update({ resolving: true });
      try {
        await action();
      } catch (error) {
        if (!this.discarded) this.update({ status: "conflict", error });
      } finally {
        this.update({ resolving: false });
      }
    });
  }

  // Opening and closing

  /** Call when a page opens, and call the result when it closes. Closing saves any edits. */
  acquire(): () => void {
    this.users += 1;
    sessions.set(this.pageId, this);
    listenForLeaving();
    // Edits from an earlier visit.
    if (this.state.status === "unsaved" && !this.running) this.schedule();
    return () => {
      this.users -= 1;
      if (this.users > 0) return;
      void this.flush().then(() => {
        if (this.users === 0 && !this.hasUnsavedEdits && sessions.get(this.pageId) === this) {
          sessions.delete(this.pageId);
        }
      });
    };
  }

  /** Throws away the edits, for example because the page was deleted. */
  discard(): void {
    this.cancelTimer();
    this.discarded = true;
    this.deps.drafts.clear(this.pageId, true);
    if (sessions.get(this.pageId) === this) sessions.delete(this.pageId);
  }
}

/** Open pages, and closed ones whose edits are not saved yet. */
const sessions = new Map<string, PageSession>();

/** The page's session, or a new one that starts from `page`. */
export function openSession(page: DocPage, deps: PageSessionDeps): PageSession {
  const existing = sessions.get(page.id);
  if (existing) return existing;
  const session = new PageSession(page, deps);
  sessions.set(page.id, session);
  return session;
}

export function findSession(pageId: string): PageSession | undefined {
  return sessions.get(pageId);
}

/** Saves every page with unsaved edits. False if any edits are still unsaved. */
export async function flushAllSessions(): Promise<boolean> {
  const results = await Promise.all([...sessions.values()].map((session) => session.flush()));
  return results.every(Boolean);
}

export function discardAllSessions(): void {
  [...sessions.values()].forEach((session) => session.discard());
}

let listening = false;

function listenForLeaving(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("beforeunload", (event) => {
    if (![...sessions.values()].some((session) => session.hasUnsavedEdits)) return;
    event.preventDefault();
    // Chrome before version 119 only asks when this is set.
    event.returnValue = "";
  });
  // Switching tabs or apps may be the last chance to save, especially on phones.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushAllSessions();
  });
  window.addEventListener("online", () => void flushAllSessions());
}
