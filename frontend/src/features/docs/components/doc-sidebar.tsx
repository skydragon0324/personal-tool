import { ActionIcon, Button, Group, Loader, Text } from "@mantine/core";
import { useEffect, useRef, useState } from "react";

import Link from "@/components/link";
import { ChevronRightIcon, PlusIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";

import { useDocsBase } from "../hooks/use-docs-base";
import type { NewDocActions } from "../hooks/use-new-doc";
import type { DocDetail, DocFilter, DocSummary } from "../types";
import { docHref, docListHref, pageHref } from "../utils/page-tree";
import { DocMenu } from "./doc-actions";
import { FileIcon } from "./doc-icons";
import { DocMarks } from "./doc-list";
import { DocFilterMenu, DocSearch } from "./doc-search";
import { PageTree } from "./page-tree";

/** The documents beside the open one. The open one also shows its pages. */
export function DocSidebar({
  docs,
  docId,
  current,
  pageId,
  showBoards,
  show,
  onShow,
  search,
  onSearch,
  isLoading,
  onRetry,
  emptyText,
  onNavigate,
  create,
}: {
  docs: DocSummary[];
  docId: string | null;
  /** The open document, once it has loaded. */
  current: DocDetail | null;
  /** The open page. */
  pageId: string | null;
  /** Say which board each document is on. */
  showBoards: boolean;
  show: DocFilter;
  onShow: (show: DocFilter) => void;
  search: string;
  onSearch: (search: string) => void;
  isLoading: boolean;
  /** Set when the list could not be loaded. */
  onRetry: (() => void) | null;
  /** Shown below the open document when the list is empty. */
  emptyText: string | null;
  /** Called when something is opened, for example to close the drawer around this. */
  onNavigate?: () => void;
  /** Null if the user cannot create documents. */
  create: NewDocActions | null;
}) {
  const base = useDocsBase();
  const startCreating =
    create &&
    ((templateId?: string) => {
      onNavigate?.();
      create.startCreating(templateId);
    });
  // A search or filter must not hide the open document and its pages.
  const isListed = docs.some((doc) => doc.id === current?.id);
  const shown = current && !isListed ? [current, ...docs] : docs;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-lg font-bold">
          <Link
            href={docListHref(base)}
            onClick={onNavigate}
            title={t("docs.seeAll")}
            className="text-[var(--app-text)] hover:text-[var(--app-primary)]"
          >
            {t("board.viewDocuments")}
          </Link>
        </h2>
        {startCreating ? (
          <ActionIcon
            size="md"
            aria-label={t("docs.newDoc")}
            title={t("docs.newDoc")}
            onClick={() => startCreating()}
          >
            <PlusIcon size={18} />
          </ActionIcon>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <DocSearch size="xs" value={search} onChange={onSearch} />
        <DocFilterMenu show={show} onShow={onShow} />
      </div>
      {shown.length ? (
        <ul aria-label={t("shell.docs")} className="m-0 list-none space-y-0.5 p-0">
          {shown.map((doc) => (
            <DocItem
              key={doc.id}
              doc={doc}
              isOpen={doc.id === docId}
              detail={doc.id === current?.id ? current : null}
              pageId={pageId}
              note={doc === current ? t("docs.openNow") : null}
              showBoard={showBoards}
              onNavigate={onNavigate}
              onUseTemplate={startCreating}
            />
          ))}
        </ul>
      ) : null}
      {isLoading ? (
        <Group justify="center" py="md">
          <Loader size="sm" />
        </Group>
      ) : null}
      {onRetry ? (
        <div role="alert">
          <Text size="sm">{t("docs.couldNotLoadList")}</Text>
          <Button size="compact-xs" variant="light" mt={4} onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {emptyText ? (
        <Text size="sm" c="dimmed" px={4}>
          {emptyText}
        </Text>
      ) : null}
    </div>
  );
}

function DocItem({
  doc,
  isOpen,
  detail,
  pageId,
  note,
  showBoard,
  onNavigate,
  onUseTemplate,
}: {
  doc: DocSummary;
  isOpen: boolean;
  /** The document with its pages, if it is the open one and has loaded. */
  detail: DocDetail | null;
  pageId: string | null;
  note: string | null;
  showBoard: boolean;
  onNavigate?: () => void;
  onUseTemplate: ((templateId: string) => void) | null;
}) {
  const base = useDocsBase();
  const rowRef = useRef<HTMLDivElement>(null);
  const [pagesShown, setPagesShown] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    setPagesShown(true);
    // It can be far down the list, for example after following a link.
    rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [isOpen]);

  const details = [
    note,
    showBoard ? (doc.board_name ?? t("shell.sharedWithYou")) : null,
    doc.role === "view" ? t("docs.roleView") : null,
    doc.role === "comment" ? t("docs.roleComment") : null,
  ].filter(Boolean);

  return (
    <li>
      <div
        ref={rowRef}
        className={`doc-row flex items-start gap-1 rounded-md pr-1 ${
          isOpen
            ? "is-open"
            : "hover:bg-[var(--app-surface-muted)]"
        }`}
      >
        {isOpen ? (
          <button
            type="button"
            aria-expanded={pagesShown}
            aria-label={t("docs.togglePages", { title: doc.title })}
            onClick={() => setPagesShown((shown) => !shown)}
            className="flex h-8 w-6 shrink-0 items-center justify-center text-[var(--app-text-muted)]"
          >
            <ChevronRightIcon
              size={14}
              className={`transition-transform ${pagesShown ? "rotate-90" : ""}`}
            />
          </button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
        <FileIcon className="mt-2 shrink-0 text-[var(--app-text-muted)]" />
        <div className="min-w-0 flex-1 py-1.5">
          <Link
            href={doc.match ? pageHref(doc.id, doc.match.page_id, base) : docHref(doc.id, base)}
            aria-current={isOpen ? "true" : undefined}
            onClick={onNavigate}
            className={`block break-words text-sm hover:text-[var(--app-primary)] ${
              isOpen ? "font-bold" : "font-medium"
            } text-[var(--app-text)]`}
          >
            {doc.title}
          </Link>
          {details.length ? (
            <p className="m-0 truncate text-xs text-[var(--app-text-muted)]">
              {details.join(" · ")}
            </p>
          ) : null}
          {doc.match ? (
            <p className="m-0 line-clamp-2 break-words text-xs text-[var(--app-text-muted)]">
              {t("docs.matchIn", { title: doc.match.title })}
              {doc.match.snippet ? ` ${doc.match.snippet}` : null}
            </p>
          ) : null}
          <DocMarks doc={doc} />
          {doc.template_kind && !doc.archived_at && onUseTemplate ? (
            <Button
              size="compact-xs"
              variant="light"
              mt={4}
              onClick={() => onUseTemplate(doc.id)}
            >
              {t("docs.useTemplate")}
            </Button>
          ) : null}
        </div>
        <DocMenu doc={doc} pageIds={detail?.pages.map((page) => page.id)} />
      </div>
      {detail && pagesShown ? (
        <div className="ml-3 border-0 border-l border-solid border-[var(--app-border)] py-1 pl-1">
          <PageTree doc={detail} currentPageId={pageId} onNavigate={onNavigate} />
        </div>
      ) : null}
    </li>
  );
}
