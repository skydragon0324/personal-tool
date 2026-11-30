import { Badge, Button, Group, Loader, SegmentedControl, Text, TextInput } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useEffect, useState } from "react";

import Link from "@/components/link";
import { PageHeader } from "@/features/shell/components/page-header";
import { t } from "@/i18n";
import { formatDateTime } from "@/lib/dates";
import { useRouter } from "@/lib/navigation";
import { notifyApiError } from "@/lib/notify";

import { useDocMutations, useDocs } from "../hooks/use-docs";
import type { DocFilter, DocSummary } from "../types";
import { docHref, pageHref } from "../utils/page-tree";
import { DocMenu, FavoriteButton } from "./doc-actions";
import { NewDocModal } from "./doc-dialogs";

const SEARCH_DEBOUNCE_MS = 200;

/** Find, create and organize documents. */
export function DocsPage() {
  const router = useRouter();
  const [show, setShow] = useState<DocFilter>("active");
  const [search, setSearch] = useState("");
  const [query] = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const docsQuery = useDocs(show, query);
  const { create } = useDocMutations();
  const [creating, setCreating] = useState(false);
  const docs = docsQuery.data ?? [];

  useEffect(() => {
    document.title = `${t("shell.docs")} · ${t("common.appName")}`;
    return () => {
      document.title = t("common.appName");
    };
  }, []);

  const emptyText = query
    ? t("docs.noMatches")
    : show === "favorites"
      ? t("docs.noFavorites")
      : show === "archived"
        ? t("docs.noArchived")
        : t("docs.noDocsHint");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={t("shell.docs")} description={t("docs.pageDescription")}>
        <Button onClick={() => setCreating(true)}>{t("docs.newDoc")}</Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-[1480px] space-y-5 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
          <div className="flex flex-wrap items-center gap-3">
            <TextInput
              type="search"
              aria-label={t("docs.search")}
              placeholder={t("docs.search")}
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              maxLength={100}
              className="min-w-0 flex-1 basis-60 sm:max-w-md"
            />
            <SegmentedControl
              aria-label={t("docs.show")}
              value={show}
              onChange={(value) => setShow(value as DocFilter)}
              data={[
                { value: "active", label: t("docs.showAll") },
                { value: "favorites", label: t("docs.showFavorites") },
                { value: "archived", label: t("docs.showArchived") },
              ]}
            />
          </div>

          {docsQuery.isLoading ? (
            <Group justify="center" py="xl">
              <Loader />
            </Group>
          ) : null}
          {docsQuery.isError ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center" role="alert">
              <Text>{t("docs.couldNotLoadList")}</Text>
              <Button variant="light" onClick={() => void docsQuery.refetch()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : null}
          {docsQuery.isSuccess && docs.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              {!query && show === "active" ? (
                <h2 className="font-display text-2xl text-[var(--app-text)]">{t("docs.noDocs")}</h2>
              ) : null}
              <Text c="dimmed" maw={420}>
                {emptyText}
              </Text>
              {!query && show === "active" ? (
                <Button onClick={() => setCreating(true)}>{t("docs.createDoc")}</Button>
              ) : null}
            </div>
          ) : null}
          {docs.length > 0 && !docsQuery.isError ? (
            <ul
              aria-label={t("shell.docs")}
              className="m-0 list-none divide-y divide-[var(--app-border)] overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] p-0"
            >
              {docs.map((doc) => (
                <DocRow key={doc.id} doc={doc} />
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      <NewDocModal
        opened={creating}
        submitting={create.isPending}
        onClose={() => setCreating(false)}
        onSubmit={(title, boardId) =>
          create.mutate(
            { title, board_id: boardId, first_page_title: t("docs.untitledPage") },
            {
              onSuccess: (doc) => {
                setCreating(false);
                router.push(docHref(doc.id));
              },
              onError: (error) => notifyApiError(error, t("docs.couldNotCreate")),
            },
          )
        }
      />
    </div>
  );
}

function DocRow({ doc }: { doc: DocSummary }) {
  return (
    <li className="flex items-center gap-2 px-3 py-3 hover:bg-[var(--app-surface-muted)] sm:px-5">
      <FavoriteButton doc={doc} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={doc.match ? pageHref(doc.id, doc.match.page_id) : docHref(doc.id)}
            className="min-w-0 break-words font-display text-lg font-semibold text-[var(--app-text)] hover:text-[var(--app-primary)]"
          >
            {doc.title}
          </Link>
          {doc.role === "view" ? (
            <Badge variant="light" color="gray">
              {t("docs.roleView")}
            </Badge>
          ) : null}
          {doc.role === "comment" ? (
            <Badge variant="light" color="gray">
              {t("docs.roleComment")}
            </Badge>
          ) : null}
        </div>
        {doc.match ? (
          <p className="m-0 mt-0.5 break-words text-sm text-[var(--app-text)]">
            {t("docs.matchIn", { title: doc.match.title })}
            {doc.match.snippet ? (
              <span className="text-[var(--app-text-muted)]"> {doc.match.snippet}</span>
            ) : null}
          </p>
        ) : null}
        <p className="m-0 mt-0.5 text-xs text-[var(--app-text-muted)]">
          {doc.board_name ?? t("shell.sharedWithYou")}
          {" · "}
          {t("docs.pageCount", { count: doc.page_count })}
          {" · "}
          {t("docs.updated", { date: formatDateTime(doc.updated_at) })}
        </p>
      </div>
      <DocMenu doc={doc} />
    </li>
  );
}
