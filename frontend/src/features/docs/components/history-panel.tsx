import { Alert, Button, Group, Loader, Text } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { ResetIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { formatDateTime, formatRecentDateTime } from "@/lib/dates";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { docKeys } from "../api/doc-queries";
import { useDocRevision, useDocRevisions, useStoreSavedPage } from "../hooks/use-docs";
import type { DocPage, DocRevisionSummary } from "../types";
import { saveBefore } from "./doc-actions";
import { BackIcon, EyeIcon } from "./doc-icons";
import { PageContent } from "./page-content";
import { PersonAvatar } from "./person-avatar";

function kindLabel(kind: DocRevisionSummary["kind"]): string | null {
  switch (kind) {
    case "created":
      return t("docs.kindCreated");
    case "edit":
      return null;
    case "restore":
      return t("docs.kindRestore");
    case "conflict":
      return t("docs.kindConflict");
  }
}

function revisionPeople(revision: DocRevisionSummary): string[] {
  if (revision.contributor_names.length) return revision.contributor_names;
  return [revision.user_name ?? t("docs.deletedUser")];
}

/** The newest one that is not a conflict copy is what the page shows now. */
function currentRevisionId(revisions: DocRevisionSummary[]): string | undefined {
  return revisions
    .filter((item) => item.kind !== "conflict")
    .reduce<DocRevisionSummary | null>(
      (newest, item) => (newest && newest.version > item.version ? newest : item),
      null,
    )?.id;
}

/** A page's saved versions, newest first. The chosen one is shown in place of the page. */
export function HistoryPanel({
  page,
  selectedId,
  onSelect,
}: {
  page: DocPage;
  /** Null for the current version. */
  selectedId: string | null;
  onSelect: (revisionId: string | null) => void;
}) {
  const revisionsQuery = useDocRevisions(page.id, true);
  const revisions = revisionsQuery.data ?? [];
  const currentId = currentRevisionId(revisions);
  const shownId = selectedId ?? currentId;

  const listRef = useRef<HTMLUListElement>(null);
  const before = useRef(selectedId);
  useEffect(() => {
    // The button that went back to the current version is gone, so the focus needs a new place.
    if (before.current && !selectedId && document.activeElement === document.body) {
      listRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    }
    before.current = selectedId;
  }, [selectedId]);

  return (
    <>
      <Text size="xs" c="dimmed" mb="sm">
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
      <ul ref={listRef} aria-label={t("docs.versions")} className="doc-versions">
        {revisions.map((item) => {
          const people = revisionPeople(item);
          const contributor = page.contributors.find(
            (person) => person.display_name === people[0],
          );
          const label = kindLabel(item.kind);
          return (
            <li key={item.id}>
              <button
                type="button"
                aria-pressed={item.id === shownId}
                title={formatDateTime(item.updated_at)}
                onClick={() => onSelect(item.id === currentId ? null : item.id)}
                className="doc-version"
              >
                <PersonAvatar name={people[0]} id={contributor?.id} size={34} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">
                    {formatRecentDateTime(item.updated_at)}
                  </span>
                  <span className="block break-words text-xs text-[var(--app-text-muted)]">
                    {[people.join(", "), label].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {item.id === currentId ? (
                  <span className="doc-pill is-current">{t("docs.current")}</span>
                ) : null}
                {item.id === selectedId ? (
                  <span className="doc-pill">{t("docs.selected")}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** An earlier version of a page, read-only. People who can edit the page can restore it. */
export function PreviousVersion({
  page,
  revisionId,
  canRestore,
  onClose,
}: {
  page: DocPage;
  revisionId: string;
  /** False when the page cannot be edited, for example because it is protected. */
  canRestore: boolean;
  /** Goes back to the current version. */
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const storeSavedPage = useStoreSavedPage();
  const revisionsQuery = useDocRevisions(page.id, true);
  const revisionQuery = useDocRevision(page.id, revisionId);
  const revision = revisionQuery.data;

  const restore = useMutation({
    mutationFn: async () => {
      // Edits that are not saved yet must be in the history before they are replaced.
      if (!(await saveBefore([page.id]))) return null;
      const { version } = await apiClient.getDocPage(page.id);
      return apiClient.restoreDocRevision(page.id, revisionId, version);
    },
    onSuccess: (restored) => {
      if (!restored) return;
      storeSavedPage(restored);
      void revisionsQuery.refetch();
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
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <h2 className="doc-title min-w-0 flex-1 basis-60">{revision?.title}</h2>
        <Group gap="sm">
          <Button variant="default" leftSection={<BackIcon />} onClick={onClose}>
            {t("docs.returnToCurrent")}
          </Button>
          {canRestore && revision ? (
            <Button
              leftSection={<ResetIcon />}
              loading={restore.isPending}
              onClick={() => restore.mutate()}
            >
              {t("docs.restoreVersion")}
            </Button>
          ) : null}
        </Group>
      </div>
      {revisionQuery.isLoading ? <Loader size="sm" /> : null}
      {revisionQuery.isError ? (
        <Alert color="red" role="alert">
          {t("docs.couldNotLoadVersion")}{" "}
          <Button
            size="compact-xs"
            variant="light"
            onClick={() => void revisionQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </Alert>
      ) : null}
      {revision ? (
        <>
          <p className="doc-version-notice" role="status">
            <EyeIcon size={18} className="shrink-0" />
            <span>
              <strong>{t("docs.viewingPrevious")}</strong>
              {" • "}
              {t("docs.versionBy", {
                date: formatRecentDateTime(revision.updated_at),
                names: revisionPeople(revision).join(", "),
              })}
            </span>
          </p>
          <PageContent
            key={`${revision.id}-${revision.updated_at}`}
            content={revision.content}
            label={t("docs.versionText")}
          />
        </>
      ) : null}
    </>
  );
}
