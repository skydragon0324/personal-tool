import { Alert, Button, Group, Loader, Modal, Text } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { formatDateTime } from "@/lib/dates";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { docKeys } from "../api/doc-queries";
import { useDocRevision, useDocRevisions, useStoreSavedPage } from "../hooks/use-docs";
import type { DocPage, DocRevisionSummary } from "../types";
import { findSession } from "../utils/page-session";
import { saveBefore } from "./doc-actions";
import { PageContent } from "./page-content";

function kindLabel(kind: DocRevisionSummary["kind"]): string {
  switch (kind) {
    case "created":
      return t("docs.kindCreated");
    case "edit":
      return t("docs.kindEdit");
    case "restore":
      return t("docs.kindRestore");
    case "conflict":
      return t("docs.kindConflict");
  }
}

/** A page's saved versions. People who can edit the page can look at them and restore one. */
export function HistoryModal({
  page,
  title,
  opened,
  canRestore,
  onClose,
}: {
  page: DocPage;
  /** The page's current title. `page` can be older. */
  title: string;
  opened: boolean;
  /** False for archived documents. */
  canRestore: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const storeSavedPage = useStoreSavedPage();
  const revisionsQuery = useDocRevisions(page.id, opened);
  const revisions = revisionsQuery.data ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = revisions.find((item) => item.id === selectedId) ?? null;
  const revisionQuery = useDocRevision(page.id, opened ? (selected?.id ?? null) : null);
  const revision = revisionQuery.data;
  // The newest one that is not a conflict copy is what the page shows now.
  const currentId = revisions
    .filter((item) => item.kind !== "conflict")
    .reduce<DocRevisionSummary | null>(
      (newest, item) => (newest && newest.version > item.version ? newest : item),
      null,
    )?.id;

  useEffect(() => {
    if (opened) setSelectedId(null);
  }, [opened]);

  const restore = useMutation({
    mutationFn: async (revisionId: string) => {
      // Edits that are not saved yet must be in the history before they are replaced.
      if (!(await saveBefore([page.id]))) return null;
      const version = findSession(page.id)?.getState().version ?? page.version;
      return apiClient.restoreDocRevision(page.id, revisionId, version);
    },
    onSuccess: (restored) => {
      if (!restored) return;
      findSession(page.id)?.receive(restored);
      queryClient.setQueryData(docKeys.page(page.id), restored);
      storeSavedPage(restored);
      notifySuccess(t("docs.versionRestored"));
      onClose();
    },
    onError: (error) => {
      notifyApiError(error, t("docs.couldNotRestore"));
      // Usually, someone else has just changed the page.
      void queryClient.invalidateQueries({ queryKey: docKeys.page(page.id) });
      void revisionsQuery.refetch();
    },
  });

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t("docs.historyTitle", { title })}
      size="min(96vw, 64rem)"
      radius="lg"
    >
      <Text size="sm" c="dimmed" mb="sm">
        {t("docs.historyBody")}
      </Text>
      {revisionsQuery.isLoading ? <Loader size="sm" /> : null}
      {revisionsQuery.isError ? (
        <Alert color="red" role="alert">
          {t("docs.couldNotLoadHistory")}{" "}
          <Button
            size="compact-xs"
            variant="light"
            onClick={() => void revisionsQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </Alert>
      ) : null}
      <div className="grid gap-4 md:grid-cols-[17rem_minmax(0,1fr)]">
        <ul
          aria-label={t("docs.versions")}
          className="m-0 max-h-60 list-none space-y-1 overflow-y-auto p-0 md:max-h-[60vh]"
        >
          {revisions.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-pressed={item.id === selectedId}
                onClick={() => setSelectedId(item.id)}
                className={`w-full rounded-md px-3 py-2 text-left ${
                  item.id === selectedId
                    ? "bg-[var(--app-primary-soft)]"
                    : "hover:bg-[var(--app-surface-muted)]"
                }`}
              >
                <span className="block text-sm font-medium">{formatDateTime(item.updated_at)}</span>
                <span className="block text-xs text-[var(--app-text-muted)]">
                  {item.id === currentId ? t("docs.currentVersion") : kindLabel(item.kind)}
                  {" · "}
                  {item.user_name ?? t("docs.deletedUser")}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0">
          {!selected && revisions.length ? (
            <Text size="sm" c="dimmed">
              {t("docs.chooseVersion")}
            </Text>
          ) : null}
          {selected && revisionQuery.isLoading ? <Loader size="sm" /> : null}
          {selected && revisionQuery.isError ? (
            <Text size="sm" c="red" role="alert">
              {t("docs.couldNotLoadVersion")}
            </Text>
          ) : null}
          {selected && revision ? (
            <>
              <Group justify="space-between" mb="sm" wrap="nowrap" align="flex-start">
                <h3 className="m-0 min-w-0 break-words font-display text-xl font-semibold">
                  {revision.title}
                </h3>
                {canRestore && selected.id !== currentId ? (
                  <Button
                    size="xs"
                    className="shrink-0"
                    loading={restore.isPending}
                    onClick={() => restore.mutate(revision.id)}
                  >
                    {t("docs.restoreVersion")}
                  </Button>
                ) : null}
              </Group>
              <div className="max-h-[55vh] overflow-y-auto">
                <PageContent
                  key={`${revision.id}-${revision.updated_at}`}
                  content={revision.content}
                />
              </div>
            </>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
