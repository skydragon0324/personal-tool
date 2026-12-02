import type { TiptapJSON } from "@/features/board/types";

/**
 * Unsaved page edits, kept in this browser until the server has saved them.
 *
 * The prefix is not one that `clearUserLocalState` removes, so edits survive an expired session.
 * Each user only sees their own. Logging out deletes them, and so does someone else signing in.
 */
const PREFIX = "task-management-doc-draft:";

export interface DocDraft {
  /** The edits, as a Yjs update in base64. Merging them twice has no effect. */
  update: string;
  /** The whole page with the edits. Only used if the page itself is gone. */
  title: string;
  content: TiptapJSON | null;
}

/** What the app kept before live editing: whole changed fields, based on a saved version. */
export interface OldDraft {
  version: number;
  title?: string;
  content?: TiptapJSON | null;
}

export interface DraftStore {
  /** Where this tab keeps its draft of a page. */
  key: (pageId: string) => string;
  read: (pageId: string) => DocDraft | null;
  readOld: (pageId: string) => OldDraft | null;
  /** False if the browser could not store it. */
  write: (pageId: string, draft: DocDraft) => boolean;
  clear: (pageId: string) => void;
  clearOld: (pageId: string) => void;
}

// Each tab has its own drafts, so one tab saving its edits never deletes another tab's. A new tab
// picks up the drafts of tabs that were closed.
const tab = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

function keysWith(prefix: string, storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(
    (key): key is string => key !== null && key.startsWith(prefix),
  );
}

function parse(value: string | null): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value ?? "null");
    return typeof parsed === "object" && parsed !== null ? { ...parsed } : null;
  } catch {
    return null;
  }
}

function asDraft(value: Record<string, unknown> | null): DocDraft | null {
  if (!value || typeof value.update !== "string" || typeof value.title !== "string") return null;
  return {
    update: value.update,
    title: value.title,
    content: (value.content ?? null) as TiptapJSON | null,
  };
}

/** Every draft of a page, from this and other tabs, with the key to delete each one. */
export function draftsOf(
  userId: string,
  pageId: string,
  storage: Storage = window.localStorage,
): { key: string; draft: DocDraft }[] {
  try {
    return keysWith(`${PREFIX}${userId}:${pageId}`, storage).flatMap((key) => {
      const draft = asDraft(parse(storage.getItem(key)));
      return draft ? [{ key, draft }] : [];
    });
  } catch {
    return [];
  }
}

export function removeDraft(key: string, storage: Storage = window.localStorage): void {
  try {
    storage.removeItem(key);
  } catch {
    // Storage is blocked, so there is nothing to delete.
  }
}

export function draftStore(userId: string, storage: Storage = window.localStorage): DraftStore {
  const oldKey = (pageId: string) => `${PREFIX}${userId}:${pageId}`;
  const key = (pageId: string) => `${oldKey(pageId)}:${tab}`;
  return {
    key,
    read: (pageId) => {
      try {
        return asDraft(parse(storage.getItem(key(pageId))));
      } catch {
        return null;
      }
    },
    readOld: (pageId) => {
      try {
        const value = parse(storage.getItem(oldKey(pageId)));
        return typeof value?.version === "number" ? (value as unknown as OldDraft) : null;
      } catch {
        return null;
      }
    },
    write: (pageId, draft) => {
      try {
        storage.setItem(key(pageId), JSON.stringify(draft));
        return true;
      } catch {
        // Storage is full or blocked. The edits are still in memory, and closing the tab asks first.
        return false;
      }
    },
    clear: (pageId) => removeDraft(key(pageId), storage),
    clearOld: (pageId) => removeDraft(oldKey(pageId), storage),
  };
}

/** Deletes every draft of a page: its edits are saved somewhere else, or it was deleted. */
export function clearDraftsOf(
  userId: string,
  pageId: string,
  storage: Storage = window.localStorage,
): void {
  try {
    keysWith(`${PREFIX}${userId}:${pageId}`, storage).forEach((key) => storage.removeItem(key));
  } catch {
    // Storage is blocked, so there is nothing to delete.
  }
}

export function hasDocDrafts(storage: Storage = window.localStorage): boolean {
  try {
    return keysWith(PREFIX, storage).length > 0;
  } catch {
    return false;
  }
}

/** Deletes every draft, except those of `keepUserId`. */
export function clearDocDrafts(keepUserId?: string, storage: Storage = window.localStorage): void {
  try {
    for (const key of keysWith(PREFIX, storage)) {
      if (!keepUserId || !key.startsWith(`${PREFIX}${keepUserId}:`)) storage.removeItem(key);
    }
  } catch {
    // Storage is blocked, so there is nothing to delete.
  }
}
