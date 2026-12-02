import { notifications } from "@mantine/notifications";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useAuth } from "@/features/auth/components/auth-provider";
import { t } from "@/i18n";
import { apiUrl } from "@/lib/api-client";

import { docKeys } from "../api/doc-queries";
import { FORMAT_VERSION } from "../editor/doc-schema";
import { draftStore } from "../utils/doc-drafts";
import {
  openLiveSocket,
  openSession,
  type LiveSession,
  type LiveState,
} from "../utils/live-session";

const REFRESH_DELAY_MS = 1500;
const pendingRefreshes = new Map<string, ReturnType<typeof setTimeout>>();

/** Updates what is shown about a page elsewhere. Not more often than needed while someone types. */
function refreshLater(queryClient: QueryClient, pageId: string): void {
  if (pendingRefreshes.has(pageId)) return;
  pendingRefreshes.set(
    pageId,
    setTimeout(() => {
      pendingRefreshes.delete(pageId);
      for (const queryKey of [
        docKeys.lists,
        docKeys.details,
        docKeys.revisions(pageId),
        docKeys.pageTasks(pageId),
        docKeys.taskPages,
        docKeys.allPageReferences,
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    }, REFRESH_DELAY_MS),
  );
}

/**
 * A page that is open for live editing or reading. Its session stays open after this until all
 * edits are saved. `retry` connects again after a session was closed for good.
 */
export function useLiveSession(
  pageId: string,
  { isSyncedBlock = false }: { isSyncedBlock?: boolean } = {},
): {
  session: LiveSession;
  state: LiveState;
  retry: () => void;
} {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id ?? "";
  const [attempt, setAttempt] = useState(0);

  const session = useMemo(
    () =>
      openSession(pageId, {
        openSocket: openLiveSocket(apiUrl(""), FORMAT_VERSION),
        userId,
        drafts: draftStore(userId),
        onChanged: () => refreshLater(queryClient, pageId),
        onFailedInBackground: (title) =>
          notifications.show({
            color: "red",
            title: t("docs.notSavedTitle", { title }),
            message: t("docs.notSavedBody"),
            autoClose: false,
          }),
      }),
    // A new attempt needs a new session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pageId, userId, queryClient, attempt],
  );

  useEffect(() => {
    session.isSyncedBlock = isSyncedBlock;
    return session.acquire();
  }, [isSyncedBlock, session]);
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { session, state, retry };
}

/** The part of the text that differs. Everything before and after it is the same. */
export function changedPart(
  before: string,
  after: string,
): { start: number; removed: number; added: string } {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start += 1;
  }
  // Never between the two halves of an emoji.
  if (start > 0 && /[\uD800-\uDBFF]/.test(before[start - 1])) start -= 1;
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  if (end > 0 && /[\uDC00-\uDFFF]/.test(before[before.length - end])) end -= 1;
  return {
    start,
    removed: before.length - start - end,
    added: after.slice(start, after.length - end),
  };
}

/** The page's title or subtitle. Setting it changes only the part that differs. */
export function useSharedText(
  session: LiveSession,
  name: "title" | "subtitle",
): [string, (value: string) => void] {
  const text = useMemo(() => session.doc.getText(name), [name, session]);
  const value = useSyncExternalStore(
    useCallback(
      (onChange) => {
        text.observe(onChange);
        return () => text.unobserve(onChange);
      },
      [text],
    ),
    () => text.toString(),
  );
  const setValue = useCallback(
    (next: string) => {
      const { start, removed, added } = changedPart(text.toString(), next);
      session.doc.transact(() => {
        if (removed) text.delete(start, removed);
        if (added) text.insert(start, added);
      });
    },
    [session, text],
  );
  return [value, setValue];
}
