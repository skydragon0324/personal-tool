import { Button, Loader, Text } from "@mantine/core";

import Link from "@/components/link";
import { t } from "@/i18n";

import { useTaskDocPages } from "../hooks/use-docs";
import { pageHref } from "../utils/page-tree";

/** The document pages that reference a task. Only ones the user can open are listed. */
export function TaskDocPages({ taskId }: { taskId: string }) {
  const { data, isLoading, isError, refetch } = useTaskDocPages(taskId);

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
  if (!data.length) {
    return (
      <Text size="sm" c="dimmed">
        {t("docs.noLinkedPages")}
      </Text>
    );
  }
  return (
    <ul className="m-0 list-none space-y-1.5 p-0 text-sm">
      {data.map((page) => (
        <li key={page.page_id} className="min-w-0">
          <Link
            href={pageHref(page.doc_id, page.page_id)}
            className="block truncate text-[var(--app-primary)] hover:underline"
          >
            {page.page_title}
          </Link>
          <span className="block truncate text-xs text-[var(--app-text-muted)]">
            {page.doc_title}
          </span>
        </li>
      ))}
    </ul>
  );
}
