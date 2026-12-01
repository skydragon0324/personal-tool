import { Badge, Button, Group, Loader, Text } from "@mantine/core";
import type { ReactNode } from "react";

import Link from "@/components/link";
import { PlusIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";
import { formatDateTime, formatTimeAgo } from "@/lib/dates";

import { useDocsBase } from "../hooks/use-docs-base";
import type { NewDocActions } from "../hooks/use-new-doc";
import type { DocFilter, DocSummary } from "../types";
import { docHref, pageHref } from "../utils/page-tree";
import { DocMenu } from "./doc-actions";
import { FileIcon, UploadIcon } from "./doc-icons";
import { DocFilterMenu, DocSearch } from "./doc-search";

/** Marks for what a document is, shown next to its title. */
export function DocMarks({ doc }: { doc: DocSummary }) {
  if (!doc.is_favorite && !doc.is_wiki && !doc.is_protected && !doc.template_kind) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs">
      {doc.is_favorite ? (
        <span role="img" aria-label={t("docs.showFavorites")}>
          ⭐
        </span>
      ) : null}
      {doc.is_protected ? (
        <span role="img" aria-label={t("docs.docProtected")}>
          🔒
        </span>
      ) : null}
      {doc.is_wiki ? (
        <Badge size="xs" variant="light" color="teal">
          {t("docs.wiki")}
        </Badge>
      ) : null}
      {doc.template_kind ? (
        <Badge size="xs" variant="light" color="violet">
          {doc.template_kind === "page" ? t("docs.pageTemplate") : t("docs.docTemplate")}
        </Badge>
      ) : null}
    </span>
  );
}

/** The whole list of documents, with who made each one and when it was last edited. */
export function DocList({
  title,
  docs,
  showBoards,
  show,
  onShow,
  search,
  onSearch,
  isLoading,
  onRetry,
  empty,
  create,
}: {
  title: string;
  docs: DocSummary[];
  /** Say which board each document is on. */
  showBoards: boolean;
  show: DocFilter;
  onShow: (show: DocFilter) => void;
  search: string;
  onSearch: (search: string) => void;
  isLoading: boolean;
  /** Set when the list could not be loaded. */
  onRetry: (() => void) | null;
  /** Shown instead of the table when there are no documents. */
  empty: ReactNode;
  /** Null if the user cannot create documents. */
  create: NewDocActions | null;
}) {
  const base = useDocsBase();

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
      <h2 className="m-0 text-2xl font-bold text-[var(--app-text)]">{title}</h2>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-2 sm:max-w-md">
          <DocSearch size="sm" value={search} onChange={onSearch} />
          <DocFilterMenu show={show} onShow={onShow} size="lg" />
        </div>
        {create ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="default"
              leftSection={<UploadIcon />}
              loading={create.importing}
              onClick={create.startImport}
            >
              {t("docs.importFile")}
            </Button>
            <Button leftSection={<PlusIcon />} onClick={() => create.startCreating()}>
              {t("docs.newDoc")}
            </Button>
          </div>
        ) : null}
      </div>

      {onRetry ? (
        <div className="mt-6 flex items-center gap-3" role="alert">
          <Text>{t("docs.couldNotLoadList")}</Text>
          <Button variant="light" size="xs" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {isLoading ? (
        <Group justify="center" py="xl">
          <Loader />
        </Group>
      ) : null}
      {empty}
      {docs.length ? (
        <div className="doc-table-frame">
          <table className="doc-table">
            <thead>
              <tr>
                <th scope="col">{t("docs.name")}</th>
                <th scope="col" className="doc-table-extra">
                  {t("docs.owner")}
                </th>
                <th scope="col" className="doc-table-extra">
                  {t("docs.updatedColumn")}
                </th>
                <td />
              </tr>
            </thead>
            <tbody>
              {docs.map((doc) => {
                const owner = doc.owner_name ?? t("docs.deletedUser");
                const updated = formatTimeAgo(doc.updated_at);
                const details = [
                  showBoards ? (doc.board_name ?? t("shell.sharedWithYou")) : null,
                  doc.role === "view" ? t("docs.roleView") : null,
                  doc.role === "comment" ? t("docs.roleComment") : null,
                ].filter(Boolean);
                return (
                  <tr key={doc.id}>
                    <th scope="row">
                      <div className="flex items-start gap-3">
                        <FileIcon
                          size={20}
                          className="mt-0.5 shrink-0 text-[var(--app-text-muted)]"
                        />
                        <div className="min-w-0">
                          <span className="flex flex-wrap items-center gap-x-2">
                            <Link
                              href={
                                doc.match
                                  ? pageHref(doc.id, doc.match.page_id, base)
                                  : docHref(doc.id, base)
                              }
                              className="break-words font-semibold text-[var(--app-text)] hover:text-[var(--app-primary)]"
                            >
                              {doc.title}
                            </Link>
                            <DocMarks doc={doc} />
                          </span>
                          {details.length ? (
                            <span className="doc-table-note">{details.join(" · ")}</span>
                          ) : null}
                          <span className="doc-table-note doc-table-short">
                            {owner} · {updated}
                          </span>
                          {doc.match ? (
                            <span className="doc-table-note line-clamp-2">
                              {t("docs.matchIn", { title: doc.match.title })}
                              {doc.match.snippet ? ` ${doc.match.snippet}` : null}
                            </span>
                          ) : null}
                          {doc.template_kind && !doc.archived_at && create ? (
                            <Button
                              size="compact-xs"
                              variant="light"
                              mt={4}
                              onClick={() => create.startCreating(doc.id)}
                            >
                              {t("docs.useTemplate")}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </th>
                    <td className="doc-table-extra">{owner}</td>
                    <td className="doc-table-extra" title={formatDateTime(doc.updated_at)}>
                      {updated}
                    </td>
                    <td className="doc-table-menu">
                      <DocMenu doc={doc} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
