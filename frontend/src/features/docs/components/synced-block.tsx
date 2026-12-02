import { Button, Loader } from "@mantine/core";
import { useMemo } from "react";

import { t } from "@/i18n";

import { useDocPage } from "../hooks/use-docs";
import { useLiveSession } from "../hooks/use-live-session";
import { DocContext, useDocContext } from "./doc-context";
import { DocEditor } from "./doc-editor";
import { SaveStatus } from "./save-status";

/**
 * The content of a synced block. Every copy of the block opens the same content, so a change in
 * one place is a change everywhere.
 */
export function SyncedBlock({ syncedId }: { syncedId: string }) {
  const { session, state, retry } = useLiveSession(syncedId, { isSyncedBlock: true });
  const outer = useDocContext();
  // Its files belong to the document it was made in, which can be a different one.
  const docId = useDocPage(syncedId).data?.doc_id ?? outer.docId;
  const context = useMemo(
    () => ({ ...outer, docId, insideSyncedBlock: true }),
    [docId, outer],
  );

  const editable = state.canEdit && !state.closed && !outer.readOnly;

  if (!state.synced) {
    return (
      <div className="flex items-center gap-3 p-3 text-sm" role="status">
        {state.closed === "noAccess" ? (
          t("docEditor.syncedUnavailable")
        ) : state.closed ? (
          <>
            {t("docEditor.syncedFailed")}
            <Button size="compact-xs" variant="light" onClick={retry}>
              {t("common.retry")}
            </Button>
          </>
        ) : (
          <>
            <Loader size="xs" />
            {t("common.loading")}
          </>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="doc-synced-label">
        <span>{editable ? t("docEditor.syncedEditable") : t("docEditor.synced")}</span>
        <SaveStatus state={state} onRetry={retry} quiet />
      </div>
      <DocContext.Provider value={context}>
        <DocEditor
          session={session}
          editable={editable}
          label={t("docEditor.synced")}
        />
      </DocContext.Provider>
    </>
  );
}
