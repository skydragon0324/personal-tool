import { ActionIcon, Menu } from "@mantine/core";
import { useEffect, useMemo, useState } from "react";

import Link from "@/components/link";
import { DotsIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";
import { useRouter } from "@/lib/navigation";
import { ApiError, apiClient } from "@/lib/api-client";
import { notifyApiError, notifyConflict } from "@/lib/notify";

import { useDocMutations, useStoreSavedPage } from "../hooks/use-docs";
import { canEdit, type DocDetail, type DocPageSummary } from "../types";
import { findSession } from "../utils/page-session";
import {
  ancestorIds,
  buildPageTree,
  childPages,
  docHref,
  pageHref,
  subtreeIds,
  type PageNode,
} from "../utils/page-tree";
import { copyLink, saveBefore } from "./doc-actions";
import { DeletePageModal, MovePageModal, TitleModal } from "./doc-dialogs";

interface PageTreeProps {
  doc: DocDetail;
  currentPageId: string | null;
  /** Called when a page is chosen, for example to close the drawer around the tree. */
  onNavigate?: () => void;
}

/** A document's pages, with everything you can do to them. */
export function PageTree({ doc, currentPageId, onNavigate }: PageTreeProps) {
  const router = useRouter();
  const { addPage, duplicatePage, movePage, deletePage, refresh } = useDocMutations();
  const storeSavedPage = useStoreSavedPage();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<DocPageSummary | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [moving, setMoving] = useState<DocPageSummary | null>(null);
  const [deleting, setDeleting] = useState<DocPageSummary | null>(null);
  const editable = canEdit(doc.role) && doc.archived_at === null;
  const tree = useMemo(() => buildPageTree(doc.pages), [doc.pages]);

  function expand(ids: string[]) {
    setCollapsed((current) =>
      ids.some((id) => current.has(id))
        ? new Set([...current].filter((id) => !ids.includes(id)))
        : current,
    );
  }

  // Always show the open page. Refreshing the tree must not undo what the user collapsed.
  useEffect(() => {
    if (currentPageId) expand(ancestorIds(doc.pages, currentPageId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPageId]);

  function open(pageId: string) {
    onNavigate?.();
    router.push(pageHref(doc.id, pageId));
  }

  function add(parentId: string | null) {
    addPage.mutate(
      { docId: doc.id, title: t("docs.untitledPage"), parentId },
      {
        onSuccess: (page) => {
          if (parentId) expand([parentId]);
          open(page.id);
        },
        onError: (error) => notifyApiError(error, t("docs.couldNotAddPage")),
      },
    );
  }

  async function rename(page: DocPageSummary, title: string) {
    const session = findSession(page.id);
    if (session) {
      // The page is open or has unsaved edits, so the new title is saved with them.
      session.edit({ title });
      setRenaming(null);
      void session.flush();
      return;
    }
    setSavingName(true);
    try {
      storeSavedPage(
        await apiClient.updateDocPage(page.id, { expected_version: page.version, title }),
      );
      setRenaming(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        notifyConflict();
        void refresh(doc.id);
      } else {
        notifyApiError(error, t("docs.couldNotUpdate"));
      }
    } finally {
      setSavingName(false);
    }
  }

  async function duplicate(page: DocPageSummary) {
    if (!(await saveBefore([...subtreeIds(doc.pages, page.id)]))) return;
    duplicatePage.mutate(page.id, {
      onSuccess: (copy) => open(copy.id),
      onError: (error) => notifyApiError(error, t("docs.couldNotDuplicate")),
    });
  }

  function move(pageId: string, parentId: string | null, position: number) {
    movePage.mutate(
      { pageId, parentId, position },
      {
        onSuccess: () => {
          if (parentId) expand([parentId]);
          setMoving(null);
        },
        onError: (error) => notifyApiError(error, t("docs.couldNotMove")),
      },
    );
  }

  function remove(page: DocPageSummary, children: "move" | "delete") {
    const removed = children === "delete" ? subtreeIds(doc.pages, page.id) : new Set([page.id]);
    deletePage.mutate(
      { pageId: page.id, children },
      {
        onSuccess: () => {
          // There is nothing left to save these pages' edits to.
          removed.forEach((id) => findSession(id)?.discard());
          setDeleting(null);
          if (currentPageId && removed.has(currentPageId)) router.replace(docHref(doc.id));
        },
        onError: (error) => notifyApiError(error, t("docs.couldNotDelete")),
      },
    );
  }

  function renderNode({ page, depth, children }: PageNode) {
    const isCollapsed = collapsed.has(page.id);
    const siblings = childPages(doc.pages, page.parent_page_id);
    const index = siblings.findIndex((item) => item.id === page.id);
    const current = page.id === currentPageId;

    return (
      <li key={page.id}>
        <div
          className={`group flex items-center gap-0.5 rounded-md pr-1 ${
            current
              ? "bg-[var(--app-primary-soft,var(--app-surface-muted))]"
              : "hover:bg-[var(--app-surface-muted)]"
          }`}
          // Deep levels stop moving right, so titles always have room.
          style={{ paddingLeft: `${Math.min(depth, 6) * 0.9}rem` }}
        >
          {children.length ? (
            <button
              type="button"
              aria-expanded={!isCollapsed}
              aria-label={t("docs.toggleSubpages", { title: page.title })}
              onClick={() =>
                setCollapsed((previous) => {
                  const next = new Set(previous);
                  if (!next.delete(page.id)) next.add(page.id);
                  return next;
                })
              }
              className="flex h-8 w-6 shrink-0 items-center justify-center text-[var(--app-text-muted)]"
            >
              <span aria-hidden className={`transition-transform ${isCollapsed ? "" : "rotate-90"}`}>
                ›
              </span>
            </button>
          ) : (
            <span className="w-6 shrink-0" />
          )}
          <Link
            href={pageHref(doc.id, page.id)}
            aria-current={current ? "page" : undefined}
            onClick={onNavigate}
            title={page.title}
            className={`min-w-0 flex-1 truncate py-1.5 text-sm ${
              current ? "font-semibold text-[var(--app-primary)]" : "text-[var(--app-text)]"
            }`}
          >
            {page.title}
          </Link>
          <Menu shadow="md" position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={t("docs.menuFor", { title: page.title })}
              >
                <DotsIcon size={15} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {editable ? (
                <>
                  <Menu.Item onClick={() => add(page.id)}>{t("docs.addSubpage")}</Menu.Item>
                  <Menu.Item onClick={() => setRenaming(page)}>{t("status.rename")}</Menu.Item>
                  <Menu.Item onClick={() => void duplicate(page)}>
                    {children.length ? t("docs.duplicateWithSubpages") : t("task.duplicate")}
                  </Menu.Item>
                </>
              ) : null}
              <Menu.Item onClick={() => void copyLink(pageHref(doc.id, page.id))}>
                {t("docs.copyLink")}
              </Menu.Item>
              {editable ? (
                <>
                  <Menu.Divider />
                  <Menu.Item
                    disabled={index <= 0}
                    onClick={() => move(page.id, page.parent_page_id, index - 1)}
                  >
                    {t("docs.moveUp")}
                  </Menu.Item>
                  <Menu.Item
                    disabled={index === siblings.length - 1}
                    onClick={() => move(page.id, page.parent_page_id, index + 1)}
                  >
                    {t("docs.moveDown")}
                  </Menu.Item>
                  <Menu.Item onClick={() => setMoving(page)}>{t("docs.moveTo")}</Menu.Item>
                  <Menu.Divider />
                  <Menu.Item
                    color="red"
                    disabled={doc.pages.length <= 1}
                    onClick={() => setDeleting(page)}
                  >
                    {t("common.delete")}
                  </Menu.Item>
                </>
              ) : null}
            </Menu.Dropdown>
          </Menu>
        </div>
        {children.length && !isCollapsed ? (
          <ul className="m-0 list-none p-0">{children.map(renderNode)}</ul>
        ) : null}
      </li>
    );
  }

  return (
    <nav aria-label={t("docs.pages")} className="flex flex-col gap-2">
      <ul className="m-0 list-none p-0">{tree.map(renderNode)}</ul>
      {editable ? (
        <button
          type="button"
          disabled={addPage.isPending}
          onClick={() => add(null)}
          className="rounded-md px-2 py-1.5 text-left text-sm text-[var(--app-text-muted)] hover:bg-[var(--app-surface-muted)] hover:text-[var(--app-text)] disabled:opacity-60"
        >
          + {t("docs.addPage")}
        </button>
      ) : null}

      <TitleModal
        opened={renaming !== null}
        heading={t("docs.renamePage")}
        label={t("docs.pageTitle")}
        initial={renaming?.title ?? ""}
        submitLabel={t("common.save")}
        submitting={savingName}
        onClose={() => setRenaming(null)}
        onSubmit={(title) => renaming && void rename(renaming, title)}
      />
      <MovePageModal
        page={moving}
        pages={doc.pages}
        submitting={movePage.isPending}
        onClose={() => setMoving(null)}
        onSubmit={(parentId, position) => moving && move(moving.id, parentId, position)}
      />
      <DeletePageModal
        page={deleting}
        pages={doc.pages}
        submitting={deletePage.isPending}
        onClose={() => setDeleting(null)}
        onSubmit={(children) => deleting && remove(deleting, children)}
      />
    </nav>
  );
}
