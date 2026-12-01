import type { LiveSession } from "./live-session";

// Separate from `live-session.ts`, because signing out needs this on every page of the app, and the
// live editing code is large.

/** Open pages, and closed ones whose edits are not saved yet. */
export const openSessions = new Map<string, LiveSession>();

async function flushEach(sessions: LiveSession[]): Promise<boolean> {
  const results = await Promise.all(sessions.map((session) => session.flush()));
  return results.every(Boolean);
}

/** Waits for these pages' edits to be saved, and any open synced block's, which may be on them. */
export function flushSessions(pageIds: string[]): Promise<boolean> {
  return flushEach(
    [...openSessions.values()].filter(
      (session) => pageIds.includes(session.pageId) || session.isSyncedBlock,
    ),
  );
}

/** Waits for every page's edits to be saved. False if any are still unsaved. */
export function flushAllSessions(): Promise<boolean> {
  return flushEach([...openSessions.values()]);
}

export function discardAllSessions(): void {
  [...openSessions.values()].forEach((session) => session.discard());
}
