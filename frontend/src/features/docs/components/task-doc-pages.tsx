import { Button, CloseButton, Loader, Text } from "@mantine/core";
import { useState } from "react";

import Link from "@/components/link";
import { t } from "@/i18n";

import { notifyApiError } from "@/lib/notify";

import { useLinkPageTask, useTaskDocPages } from "../hooks/use-docs";
import { pageHref } from "../utils/page-tree";
import { PagePickerModal } from "./task-dialogs";

/** The document pages related to a task. Only ones the user can open are listed. */
export function TaskDocPages({ taskId }: { taskId: string }) {
  const { data, isLoading, isError, refetch } = useTaskDocPages(taskId);

  const link = useLinkPageTask();
  const [picking, setPicking] = useState(false);
  // The server checks for edit access to the page.
  const change = (pageId: string, linked: boolean) =>
    link.mutate(
      { pageId, taskId, linked },
      { onError: (error) => notifyApiError(error, t("docs.couldNotLinkTask")) },
    );

  if (isLoading) return <Loader size="xs" />;
  if (isError || !data) {
    return (
      <div role="alert">
        <Text size="sm">{t("docs.couldNotLoadLinked")}</Text>
        <Button size="compact-xs" variant="light" onClick={() => void refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  return (
    <>
      {data.length ? null : (
        <Text size="sm" c="dimmed">
          {t("docs.noLinkedPages")}
        </Text>
      )}
      <ul className="m-0 list-none space-y-1.5 p-0 text-sm">
        {data.map((page) => (
          <li key={page.page_id} className="flex min-w-0 items-start gap-1">
            <div className="min-w-0 flex-1">
              <Link
                href={pageHref(page.doc_id, page.page_id)}
                className="block truncate text-[var(--app-primary)] hover:underline"
              >
                {page.page_title}
              </Link>
              <span className="block truncate text-xs text-[var(--app-text-muted)]">
                {page.doc_title}
              </span>
            </div>
            {page.linked ? (
              <CloseButton
                size="sm"
                aria-label={t("docs.unlinkPage", { title: page.page_title })}
                disabled={link.isPending}
                onClick={() => change(page.page_id, false)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      <Button size="compact-sm" variant="light" mt="xs" onClick={() => setPicking(true)}>
        {t("docEditor.linkPage")}
      </Button>
      <PagePickerModal
        opened={picking}
        onClose={() => setPicking(false)}
        onPick={(page) => {
          setPicking(false);
          change(page.id, true);
        }}
      />
    </>
  );
}
