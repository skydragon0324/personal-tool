import { Button, Group, Loader, Text } from "@mantine/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import Link from "@/components/link";
import { useAuth } from "@/features/auth/components/auth-provider";
import { t } from "@/i18n";
import { useRouter, useVisit } from "@/lib/navigation";
import { notifyApiError } from "@/lib/notify";

import { isGone, useDoc, useDocMutations, useDocPage } from "../hooks/use-docs";
import { useDocsBase } from "../hooks/use-docs-base";
import { canEdit, type DocDetail } from "../types";
import { clearDraftsOf, draftsOf } from "../utils/doc-drafts";
import { findSession } from "../utils/live-session";
import { docHref, flattenPages, pageHref } from "../utils/page-tree";
import { DocBar } from "./doc-bar";
import { PagePane } from "./page-pane";
import { ShareModal } from "./share-modal";

/** One page of a document. Without `pageId`, it opens the first page. */
export function DocView({
  docId,
  pageId,
  boardId,
  onFocused,
}: {
  docId: string;
  pageId: string | null;
  /** Only open it if it is on this board. Null for any board. */
  boardId: string | null;
  /** Whether the page covers everything else, so the rest can be hidden. Pass a stable function. */
  onFocused: (focused: boolean) => void;
}) {
  const router = useRouter();
  const base = useDocsBase();
  const visit = useVisit();
  const pageQuery = useDocPage(pageId);
  const pageGone = isGone(pageQuery.error);
  const page = pageGone || pageQuery.data?.kind !== "page" ? undefined : pageQuery.data;
  // Pages can move to another document, and old links must still open them, even for people who
  // cannot open the document it was in. So the page decides which document this is.
  const isWaiting = pageId !== null && pageQuery.isLoading;
  // While another page loads, the document stays on the screen.
  const shownDocId = useRef<string | null>(null);
  const currentDocId = isWaiting ? shownDocId.current : (page?.doc_id ?? docId);
  useEffect(() => {
    shownDocId.current = currentDocId;
  }, [currentDocId]);
  const docQuery = useDoc(currentDocId);
  const doc = docQuery.data;
  const [sharing, setSharing] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const firstPageId = doc ? flattenPages(doc.pages)[0]?.page.id : undefined;

  // It is on another board, or was shared without its board. It opens on the main page instead.
  const elsewhere = doc && boardId !== null && doc.board_id !== boardId ? doc.id : null;
  useEffect(() => {
    if (elsewhere) router.replace(pageId ? pageHref(elsewhere, pageId) : docHref(elsewhere));
  }, [elsewhere, pageId, router, visit]);

  useEffect(() => {
    // Every page has its own address, so the browser's Back button and shared links work.
    if (!pageId && firstPageId && !elsewhere) {
      router.replace(pageHref(docId, firstPageId, base));
    }
  }, [base, docId, elsewhere, firstPageId, pageId, router, visit]);

  const movedTo = page && page.doc_id !== docId ? page.doc_id : null;
  useEffect(() => {
    // If it is also on another board, the page opens on the main page next.
    if (movedTo && pageId) router.replace(pageHref(movedTo, pageId, base));
  }, [base, movedTo, pageId, router, visit]);

  useEffect(() => {
    if (!focusMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // First, Escape closes what is open on top of the page.
      if (document.querySelector('[role="menu"], [role="dialog"]')) return;
      setFocusMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode]);

  // Not if the page is gone: then there is no button to leave focus mode with.
  const isFocused = focusMode && page !== undefined && page.doc_id === doc?.id;
  // Before it is shown, so nothing that should be hidden can still be used.
  useLayoutEffect(() => {
    onFocused(isFocused);
    return () => onFocused(false);
  }, [isFocused, onFocused]);

  const refetchPage = pageQuery.refetch;
  const refetchDoc = docQuery.refetch;
  const onClosed = useCallback(() => {
    void refetchPage();
    void refetchDoc();
  }, [refetchDoc, refetchPage]);

  if (docQuery.isLoading || (isWaiting && !doc) || elsewhere) {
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
          <Button component={Link} href={base} variant="default">
            {t("docs.allDocs")}
          </Button>
        </Group>
      </div>
    );
  }

  return (
    <div className={`flex min-h-0 flex-1 flex-col ${isFocused ? "doc-focus" : ""}`}>
      {page && page.doc_id === doc.id ? (
        <PagePane
          key={page.id}
          doc={doc}
          page={page}
          onShare={() => setSharing(true)}
          focusMode={focusMode}
          onFocusMode={setFocusMode}
          onClosed={onClosed}
        />
      ) : (
        <>
          <DocBar doc={doc} onShare={() => setSharing(true)} />
          <div className="min-w-0 flex-1 overflow-y-auto px-4">
            {isWaiting ? (
              <Group justify="center" py="xl">
                <Loader />
              </Group>
            ) : !pageId || movedTo ? null : pageQuery.isError && !pageGone ? (
              <div className="flex flex-col items-center gap-3 py-16 text-center" role="alert">
                <Text>{t("docs.couldNotLoadPage")}</Text>
                <Button variant="light" onClick={() => void refetchPage()}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : (
              <MissingPage key={pageId} doc={doc} pageId={pageId} />
            )}
          </div>
        </>
      )}

      <ShareModal doc={doc} opened={sharing} onClose={() => setSharing(false)} />
    </div>
  );
}

/** The page was deleted. Edits that could not be saved to it can still go in a new page. */
function MissingPage({ doc, pageId }: { doc: DocDetail; pageId: string }) {
  const router = useRouter();
  const base = useDocsBase();
  const { user } = useAuth();
  const userId = user?.id ?? "";
  const { addPage } = useDocMutations();
  const [drafts] = useState(() => {
    // The newest edits may not be in this browser's storage yet.
    findSession(pageId)?.storeDraft();
    return draftsOf(userId, pageId);
  });
  const [saving, setSaving] = useState(false);
  const canRecover =
    drafts.length > 0 && canEdit(doc.role) && !doc.is_protected && doc.archived_at === null;

  async function recover() {
    setSaving(true);
    try {
      let newPageId = "";
      for (const { draft } of drafts) {
        const page = await addPage.mutateAsync({
          docId: doc.id,
          title: draft.title.trim() || t("docs.recoveredPage"),
          parentId: null,
          content: draft.content,
        });
        newPageId ||= page.id;
      }
      // Only now that all the edits are saved somewhere else.
      findSession(pageId)?.discard();
      clearDraftsOf(userId, pageId);
      router.replace(pageHref(doc.id, newPageId, base));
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
