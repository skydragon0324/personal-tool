import { Button, Drawer, Group, Loader, Text } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useEffect, useMemo, useRef, useState } from "react";

import { t } from "@/i18n";
import { useRouter, useVisit } from "@/lib/navigation";

import { isGone, useDoc, useDocs } from "../hooks/use-docs";
import { DocsBaseContext } from "../hooks/use-docs-base";
import { useDocsTheme } from "../hooks/use-docs-theme";
import type { NewDocActions } from "../hooks/use-new-doc";
import type { DocFilter, DocSummary } from "../types";
import { keepOrder } from "../utils/doc-order";
import { boardDocsHref, docHref, DOCS_BASE } from "../utils/page-tree";
import { DocList } from "./doc-list";
import { DocSidebar } from "./doc-sidebar";
import { DocView } from "./doc-view";

const SEARCH_DEBOUNCE_MS = 200;

/**
 * The documents, with the open one beside them. Without `docId`, it opens the first one, or shows
 * the whole list for `?view=list`.
 */
export function DocsWorkspace({
  boardId,
  docId,
  pageId,
  listTitle,
  create,
}: {
  /** Only this board's documents. Null for every board. */
  boardId: string | null;
  docId: string | null;
  pageId: string | null;
  /** The browser tab's title when no document is open. */
  listTitle: string;
  /** Null if the user cannot create documents. */
  create: NewDocActions | null;
}) {
  useDocsTheme();
  const router = useRouter();
  const visit = useVisit();
  const base = boardId ? boardDocsHref(boardId) : DOCS_BASE;
  const isList = !docId && router.query.view === "list";
  const [show, setShow] = useState<DocFilter>("active");
  const [search, setSearch] = useState("");
  const [query] = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const [listOpened, setListOpened] = useState(false);
  // Hidden rather than removed, so the list is the same afterwards.
  const [focused, setFocused] = useState(false);
  const docsQuery = useDocs(show, query, { boardId, keepUpdated: true });
  // Not just from the last visit. The first document can be another one by now.
  const isLoaded = docsQuery.isSuccess && docsQuery.isFetchedAfterMount;
  const docs = useSteadyOrder(docsQuery.data, isLoaded, [boardId, show, query].join("|"));

  const openQuery = useDoc(docId);
  const openDoc = openQuery.data;
  const current =
    openDoc && !isGone(openQuery.error) && (boardId === null || openDoc.board_id === boardId)
      ? openDoc
      : null;

  const firstId = isLoaded ? docs[0]?.id : undefined;
  useEffect(() => {
    // Every document has its own address. This one is not a step for Back to return to.
    if (!docId && !isList && firstId) router.replace(docHref(firstId, base));
  }, [base, docId, firstId, isList, router, visit]);

  const pageTitle = current?.pages.find((page) => page.id === pageId)?.title;
  const title = [pageTitle, current ? current.title : listTitle, t("common.appName")]
    .filter(Boolean)
    .join(" · ");
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = t("common.appName");
    };
  }, [title]);

  const isEmpty = isLoaded && docs.length === 0;
  const isUnfiltered = !query && show === "active";
  const emptyText = query
    ? t("docs.noMatches")
    : {
        active: t("docs.noDocsHint"),
        favorites: t("docs.noFavorites"),
        wikis: t("docs.noWikis"),
        templates: t("docs.noTemplates"),
        archived: t("docs.noArchived"),
      }[show];

  const empty = isEmpty ? (
    <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
      {isUnfiltered ? (
        <h2 className="m-0 text-2xl font-bold text-[var(--app-text)]">
          {boardId ? t("docs.noBoardDocs") : t("docs.noDocs")}
        </h2>
      ) : null}
      <Text c="dimmed" maw={420}>
        {emptyText}
      </Text>
      {isUnfiltered && create && !isList ? (
        <Group>
          <Button variant="default" loading={create.importing} onClick={create.startImport}>
            {t("docs.importFile")}
          </Button>
          <Button onClick={() => create.startCreating()}>{t("docs.newDoc")}</Button>
        </Group>
      ) : null}
    </div>
  ) : null;

  const sidebar = (onNavigate?: () => void) => (
    <DocSidebar
      docs={docs}
      docId={docId}
      current={current}
      pageId={pageId}
      showBoards={boardId === null}
      show={show}
      onShow={setShow}
      search={search}
      onSearch={setSearch}
      isLoading={docsQuery.isLoading}
      onRetry={docsQuery.isError ? () => void docsQuery.refetch() : null}
      // Without an open document, this is said beside the list.
      emptyText={isEmpty && docId ? emptyText : null}
      onNavigate={onNavigate}
      create={create}
    />
  );

  if (isList) {
    return (
      <DocsBaseContext.Provider value={base}>
        <DocList
          title={boardId ? t("board.viewDocuments") : t("docs.allDocs")}
          docs={docs}
          showBoards={boardId === null}
          show={show}
          onShow={setShow}
          search={search}
          onSearch={setSearch}
          isLoading={docsQuery.isLoading}
          onRetry={docsQuery.isError ? () => void docsQuery.refetch() : null}
          empty={empty}
          create={create}
        />
      </DocsBaseContext.Provider>
    );
  }

  return (
    <DocsBaseContext.Provider value={base}>
      <div className="flex min-h-0 flex-1">
        <aside
          aria-label={t("board.viewDocuments")}
          className={`hidden w-72 shrink-0 overflow-y-auto border-0 border-r border-solid border-[var(--app-border)] p-3 ${
            focused ? "" : "md:block"
          }`}
        >
          {sidebar()}
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            className={`border-0 border-b border-solid border-[var(--app-border)] px-4 py-2 md:hidden ${
              focused ? "hidden" : ""
            }`}
          >
            <Button
              size="xs"
              variant="default"
              aria-expanded={listOpened}
              onClick={() => setListOpened(true)}
            >
              <span aria-hidden>☰&nbsp;</span>
              {t("board.viewDocuments")}
            </Button>
          </div>
          {docId ? (
            <DocView
              key={docId}
              docId={docId}
              pageId={pageId}
              boardId={boardId}
              onFocused={setFocused}
            />
          ) : docsQuery.isError ? (
            <div className="flex flex-col items-center gap-3 px-4 py-16 text-center" role="alert">
              <Text>{t("docs.couldNotLoadList")}</Text>
              <Button variant="light" onClick={() => void docsQuery.refetch()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : empty ? (
            empty
          ) : (
            <Group justify="center" py="xl">
              <Loader />
            </Group>
          )}
        </div>
      </div>
      <Drawer
        opened={listOpened}
        onClose={() => setListOpened(false)}
        title={<span className="sr-only">{t("board.viewDocuments")}</span>}
        closeButtonProps={{ "aria-label": t("docs.closePanel", { title: t("board.viewDocuments") }) }}
        size="xs"
      >
        {sidebar(() => setListOpened(false))}
      </Drawer>
    </DocsBaseContext.Provider>
  );
}

const NO_DOCS: DocSummary[] = [];

/** See `keepOrder`. A new list, such as another search, starts again with the server's order. */
function useSteadyOrder(
  docs: DocSummary[] = NO_DOCS,
  isLoaded: boolean,
  list: string,
): DocSummary[] {
  const before = useRef<{ list: string; ids: string[] }>({ list: "", ids: [] });
  const ordered = useMemo(
    () => keepOrder(docs, before.current.list === list ? before.current.ids : []),
    [docs, list],
  );
  useEffect(() => {
    if (isLoaded) before.current = { list, ids: ordered.map((doc) => doc.id) };
  }, [isLoaded, list, ordered]);
  return ordered;
}
