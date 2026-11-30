import { notifications } from "@mantine/notifications";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useAuth } from "@/features/auth/components/auth-provider";
import { t } from "@/i18n";
import { ApiError, apiClient } from "@/lib/api-client";

import type { DocPage } from "../types";
import { draftStore } from "../utils/doc-drafts";
import { openSession, type PageSession, type PageSessionState } from "../utils/page-session";
import { useStoreSavedPage } from "./use-docs";

/** The page's edits, kept and saved by its `PageSession`. Only for people who can edit. */
export function usePageSession(page: DocPage): [PageSession, PageSessionState] {
  const { user } = useAuth();
  const userId = user?.id ?? "";
  const onSaved = useStoreSavedPage();

  const session = useMemo(
    () =>
      openSession(page, {
        save: apiClient.updateDocPage,
        load: apiClient.getDocPage,
        keepCopy: apiClient.keepDocConflictCopy,
        isConflict: (error) =>
          error instanceof ApiError && error.code === "doc_page_version_stale",
        drafts: draftStore(userId),
        onSaved,
        onFailedInBackground: (title) =>
          notifications.show({
            color: "red",
            title: t("docs.notSavedTitle", { title }),
            message: t("docs.notSavedBody"),
            autoClose: false,
          }),
      }),
    // Only the first version of a page starts a session. Newer ones go through `receive` below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page.id, userId, onSaved],
  );

  useEffect(() => session.acquire(), [session]);
  useEffect(() => session.receive(page), [session, page]);

  return [session, useSyncExternalStore(session.subscribe, session.getState)];
}
