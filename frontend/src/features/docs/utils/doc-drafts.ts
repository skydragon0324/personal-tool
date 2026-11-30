import type { TiptapJSON } from "@/features/board/types";

/**
 * Unsaved page edits, kept in this browser until they are saved.
 *
 * The prefix is not one that `clearUserLocalState` removes, so edits survive an expired session.
 * Each user only sees their own. Logging out deletes them, and so does someone else signing in.
 */
const PREFIX = "task-management-doc-draft:";

export interface DocDraft {
  /** The saved version these edits started from. */
  version: number;
  /** Only what was changed. */
  title?: string;
  content?: TiptapJSON | null;
  /** Which open copy of the app wrote this, so one tab does not delete another tab's edits. */
  writer: string;
}

export interface DraftStore {
  read: (pageId: string) => DocDraft | null;
  /** False if the browser could not store it. */
  write: (pageId: string, draft: Omit<DocDraft, "writer">) => boolean;
  /** Deletes the draft if this tab wrote it, or whoever wrote it with `force`. */
  clear: (pageId: string, force?: boolean) => void;
}

const writer = `${Date.now()}-${Math.random()}`;

function isDraft(value: unknown): value is DocDraft {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as DocDraft).version === "number" &&
    ("title" in value || "content" in value)
  );
}

export function draftStore(userId: string, storage: Storage = window.localStorage): DraftStore {
  const key = (pageId: string) => `${PREFIX}${userId}:${pageId}`;
  const read = (pageId: string): DocDraft | null => {
    try {
      const value: unknown = JSON.parse(storage.getItem(key(pageId)) ?? "null");
      return isDraft(value) ? value : null;
    } catch {
      return null;
    }
  };
  return {
    read,
    write: (pageId, draft) => {
      try {
        storage.setItem(key(pageId), JSON.stringify({ ...draft, writer }));
        return true;
      } catch {
        // Storage is full or blocked. The edits are still in memory, and closing the tab asks first.
        return false;
      }
    },
    clear: (pageId, force = false) => {
      try {
        if (force || read(pageId)?.writer === writer) storage.removeItem(key(pageId));
      } catch {
        // Storage is blocked, so there is nothing to delete.
      }
    },
  };
}

export function hasDocDrafts(storage: Storage = window.localStorage): boolean {
  try {
    return Array.from({ length: storage.length }, (_, index) => storage.key(index)).some((key) =>
      key?.startsWith(PREFIX),
    );
  } catch {
    return false;
  }
}

/** Deletes every draft, except those of `keepUserId`. */
export function clearDocDrafts(keepUserId?: string, storage: Storage = window.localStorage): void {
  try {
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(PREFIX)) continue;
      if (keepUserId && key.startsWith(`${PREFIX}${keepUserId}:`)) continue;
      storage.removeItem(key);
    }
  } catch {
    // Storage is blocked, so there is nothing to delete.
  }
}
