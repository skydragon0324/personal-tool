import { Alert, Badge, Button, Drawer, Group, Loader, Text } from "@mantine/core";
import { useEffect, useState } from "react";

import Link from "@/components/link";
import { useAuth } from "@/features/auth/components/auth-provider";
import { PageHeader } from "@/features/shell/components/page-header";
import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { useRouter } from "@/lib/navigation";
import { notifyApiError } from "@/lib/notify";

import { isGone, useDoc, useDocMutations, useDocPage } from "../hooks/use-docs";
import { canComment, canEdit, type DocDetail } from "../types";
import { draftStore } from "../utils/doc-drafts";
import { findSession } from "../utils/page-session";
import { flattenPages, pageHref } from "../utils/page-tree";
import { CommentsPanel } from "./comments-panel";
import { DocMenu, FavoriteButton } from "./doc-actions";
import { HistoryModal } from "./history-modal";
import { PageContent } from "./page-content";
import { PageEditor } from "./page-editor";
import { PageTree } from "./page-tree";
import { ShareModal } from "./share-modal";

/** A document: its page tree and one of its pages. Without `pageId`, it opens the first page. */
export function DocView({ docId, pageId }: { docId: string; pageId: string | null }) {
  const router = useRouter();
  const docQuery = useDoc(docId);
  const doc = docQuery.data;
  const [sharing, setSharing] = useState(false);
  const [treeOpened, setTreeOpened] = useState(false);
  const firstPageId = doc ? flattenPages(doc.pages)[0]?.page.id : undefined;
  const currentPage = doc?.pages.find((page) => page.id === pageId);

  useEffect(() => {
    // Every page has its own address, so the browser's Back button and shared links work.
    if (!pageId && firstPageId) router.replace(pageHref(docId, firstPageId));
  }, [docId, firstPageId, pageId, router]);

  const title = [currentPage?.title, doc?.title, t("common.appName")].filter(Boolean).join(" · ");
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = t("common.appName");
    };
  }, [title]);

  if (docQuery.isLoading) {
    return (
      <Group justify="center" py="xl">
        <Loader />
      </Group>
    );
  }

  // Also when access was removed while the document was open.
  const gone = isGone(docQuery.error);
  if (!doc || gone) {
    return (
      <div className="flex flex-col items-center gap-3 py-20 text-center" role="alert">
        <Text>{gone ? t("docs.missing") : t("docs.couldNotLoad")}</Text>
        <Group>
          {gone ? null : (
            <Button variant="light" onClick={() => void docQuery.refetch()}>
              {t("common.retry")}
            </Button>
          )}
          <Button component={Link} href="/docs" variant="default">
            {t("docs.allDocs")}
          </Button>
        </Group>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={doc.title} description={doc.board_name ?? t("shell.sharedWithYou")}>
        <Button
          variant="default"
          className="md:hidden"
          aria-expanded={treeOpened}
          onClick={() => setTreeOpened(true)}
        >
          {t("docs.pages")}
        </Button>
        <Button component={Link} href="/docs" variant="default">
          {t("docs.allDocs")}
        </Button>
        <Button variant="default" onClick={() => setSharing(true)}>
          {t("board.share")}
        </Button>
        <FavoriteButton doc={doc} />
        <DocMenu doc={doc} pageIds={doc.pages.map((page) => page.id)} />
      </PageHeader>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-72 shrink-0 overflow-y-auto border-0 border-r border-solid border-[var(--app-border)] bg-[var(--app-surface)] p-3 md:block">
          <PageTree doc={doc} currentPageId={pageId} />
        </aside>
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-4xl px-4 py-5 sm:px-8">
            {doc.archived_at ? (
              <Alert color="gray" mb="md">
                {t("docs.archivedNotice")}
              </Alert>
            ) : null}
            {pageId ? <PagePane key={pageId} doc={doc} pageId={pageId} /> : null}
          </div>
        </div>
      </div>

      <Drawer
        opened={treeOpened}
        onClose={() => setTreeOpened(false)}
        title={t("docs.pages")}
        size="xs"
      >
        <PageTree doc={doc} currentPageId={pageId} onNavigate={() => setTreeOpened(false)} />
      </Drawer>
      <ShareModal doc={doc} opened={sharing} onClose={() => setSharing(false)} />
    </div>
  );
}

function PagePane({ doc, pageId }: { doc: DocDetail; pageId: string }) {
  const pageQuery = useDocPage(pageId);
  const { data: page, error, refetch } = pageQuery;
  const [commentsOpened, setCommentsOpened] = useState(false);
  const [historyOpened, setHistoryOpened] = useState(false);
  const archived = doc.archived_at !== null;
  const mayEdit = canEdit(doc.role);
  const summary = doc.pages.find((item) => item.id === pageId);
  const treeVersion = summary?.version ?? 0;

  // The tree is checked regularly. When it has a newer version of this page, load that too.
  useEffect(() => {
    if (!page) return;
    const session = findSession(pageId);
    // While a save is running, the newer version is probably that one.
    if (session?.getState().status === "saving") return;
    const shown = mayEdit && !archived ? (session?.getState().version ?? page.version) : page.version;
    if (treeVersion > shown) void refetch();
  }, [archived, mayEdit, page, pageId, refetch, treeVersion]);

  if (pageQuery.isLoading) {
    return (
      <Group justify="center" py="xl">
        <Loader />
      </Group>
    );
  }
  // A page that belongs to another document does not open here.
  if (isGone(error) || (page && page.doc_id !== doc.id)) {
    return <MissingPage doc={doc} pageId={pageId} />;
  }
  if (!page) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center" role="alert">
        <Text>{t("docs.couldNotLoadPage")}</Text>
        <Button variant="light" onClick={() => void refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  return (
    <article>
      <Group justify="flex-end" gap="xs" mb="xs">
        {!mayEdit && !archived ? (
          <Badge variant="light" color="gray" className="mr-auto">
            {doc.role === "comment" ? t("docs.roleComment") : t("docs.roleView")}
          </Badge>
        ) : null}
        <Button size="xs" variant="subtle" onClick={() => setCommentsOpened(true)}>
          {t("docs.comments")}
        </Button>
        {mayEdit ? (
          <Button size="xs" variant="subtle" onClick={() => setHistoryOpened(true)}>
            {t("docs.history")}
          </Button>
        ) : null}
      </Group>

      {mayEdit && !archived ? (
        <PageEditor page={page} boardId={doc.board_id} />
      ) : (
        <>
          <h2 className="m-0 mb-4 break-words font-display text-3xl font-semibold text-[var(--app-text)]">
            {page.title}
          </h2>
          <PageContent key={page.version} content={page.content} />
        </>
      )}

      <Drawer
        opened={commentsOpened}
        onClose={() => setCommentsOpened(false)}
        position="right"
        title={t("docs.comments")}
      >
        <CommentsPanel
          docId={doc.id}
          pageId={page.id}
          canComment={canComment(doc.role) && !archived}
        />
      </Drawer>
      {mayEdit ? (
        <HistoryModal
          page={page}
          title={summary?.title ?? page.title}
          opened={historyOpened}
          canRestore={!archived}
          onClose={() => setHistoryOpened(false)}
        />
      ) : null}
    </article>
  );
}

/** The page was deleted. Edits that could not be saved to it can still go in a new page. */
function MissingPage({ doc, pageId }: { doc: DocDetail; pageId: string }) {
  const router = useRouter();
  const { user } = useAuth();
  const { addPage, refresh } = useDocMutations();
  const [drafts] = useState(() => draftStore(user?.id ?? ""));
  const [saving, setSaving] = useState(false);
  const draft = drafts.read(pageId);
  const canRecover =
    draft?.content !== undefined && canEdit(doc.role) && doc.archived_at === null;

  async function recover() {
    if (draft?.content === undefined) return;
    setSaving(true);
    try {
      const page = await addPage.mutateAsync({
        docId: doc.id,
        title: draft.title ?? t("docs.recoveredPage"),
        parentId: null,
      });
      await apiClient.updateDocPage(page.id, {
        expected_version: page.version,
        content: draft.content,
      });
      // Only now that the edits are saved somewhere else.
      findSession(pageId)?.discard();
      drafts.clear(pageId, true);
      await refresh(doc.id);
      router.replace(pageHref(doc.id, page.id));
    } catch (error) {
      notifyApiError(error, t("docs.couldNotAddPage"));
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center" role="alert">
      <Text>{t("docs.missingPage")}</Text>
      {canRecover ? (
        <>
          <Text size="sm" c="dimmed">
            {t("docs.recoverHint")}
          </Text>
          <Button loading={saving} onClick={() => void recover()}>
            {t("docs.recover")}
          </Button>
        </>
      ) : null}
    </div>
  );
}
