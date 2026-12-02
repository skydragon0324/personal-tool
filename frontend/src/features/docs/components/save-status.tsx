import { Button } from "@mantine/core";

import { t } from "@/i18n";

import type { CloseReason, LiveState, LiveStatus } from "../utils/live-session";
import { CheckIcon } from "./doc-icons";

function closedText(reason: CloseReason): string {
  switch (reason) {
    case "signedOut":
      return t("docs.closedSignedOut");
    case "badOrigin":
      return t("docs.closedBadOrigin");
    case "noAccess":
      return t("docs.closedNoAccess");
    case "tooLarge":
      return t("docs.closedTooLarge");
    case "reloadApp":
      return t("docs.closedReloadApp");
  }
}

function statusText(status: LiveStatus, state: LiveState): string {
  switch (status) {
    case "connecting":
      return t("docs.statusConnecting");
    case "saved":
      return t("docs.statusSaved");
    case "saving":
      return t("common.saving");
    case "offline":
      return state.hasUnsavedEdits ? t("docs.statusOfflineUnsaved") : t("docs.statusOffline");
    case "failed":
      return t("docs.statusFailed");
    case "blocked":
      return state.closed ? closedText(state.closed) : t("docs.statusBlocked");
  }
}

/** Whether the page's edits are saved. `quiet` only shows problems. */
export function SaveStatus({
  state,
  onRetry,
  quiet = false,
}: {
  state: LiveState;
  /** Connects again after the connection was closed for good. */
  onRetry: () => void;
  quiet?: boolean;
}) {
  const { status, closed, canEdit, hasUnsavedEdits } = state;
  const problem =
    status === "failed" || status === "blocked" || (status === "offline" && hasUnsavedEdits);
  // "Saved" means nothing to people who only read the page.
  if (!problem && (quiet || (!canEdit && status === "saved"))) return null;

  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-sm">
      <span
        role={problem ? "alert" : "status"}
        className={
          problem
            ? "font-medium text-rose-700 dark:text-rose-300"
            : "text-[var(--app-text-muted)]"
        }
      >
        {status === "saved" ? (
          <CheckIcon className="mr-1 inline-block align-[-0.15em] text-[#22a559]" />
        ) : null}
        {statusText(status, state)}
        {status === "blocked" && hasUnsavedEdits ? ` ${t("docs.editsKeptHere")}` : ""}
      </span>
      {closed === "reloadApp" ? (
        <Button size="compact-xs" variant="light" onClick={() => window.location.reload()}>
          {t("docs.reloadApp")}
        </Button>
      ) : null}
      {closed && closed !== "reloadApp" ? (
        <Button size="compact-xs" variant="light" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      ) : null}
    </span>
  );
}
