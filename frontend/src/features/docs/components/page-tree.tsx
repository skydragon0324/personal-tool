import { ActionIcon, Button, Menu } from "@mantine/core";
import { useEffect, useMemo, useRef, useState } from "react";

import Link from "@/components/link";
import { ChevronRightIcon, DotsIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";
import { useRouter } from "@/lib/navigation";
import { ApiError, apiClient } from "@/lib/api-client";
import { notifyApiError, notifyConflict, notifySuccess } from "@/lib/notify";

import { runExport, useImport } from "../hooks/use-doc-files";
import { useDocsBase } from "../hooks/use-docs-base";
import { useDocMutations, useStoreSavedPage } from "../hooks/use-docs";
import { canEdit, type DocDetail, type DocPageSummary } from "../types";
import { IMPORT_TYPES } from "../utils/doc-import";
import { findSession } from "../utils/live-session";
import {
  ancestorIds,
  buildPageTree,
  childPages,
  docHref,
  pageHref,
  subtreeIds,
  type PageNode,
} from "../utils/page-tree";
import { copyLink, ExportItems, saveBefore } from "./doc-actions";
import { FileIcon } from "./doc-icons";
import {
  AddTemplateModal,
  DeletePageModal,
  MovePageModal,
  MoveToDocModal,
  SaveTemplateModal,
  TitleModal,
} from "./doc-dialogs";

interface PageTreeProps {
  doc: DocDetail;
  currentPageId: string | null;
  /** Called when a page is chosen, for example to close the drawer around the tree. */
  onNavigate?: () => void;
}

/** A document's pages, with everything you can do to them. */
export function PageTree({ doc, currentPageId, onNavigate }: PageTreeProps) {
  const router = useRouter();
  const base = useDocsBase();
  const {
    addPage,
    addFromTemplate,
    duplicatePage,
    movePage,
    movePageToDoc,
    setPageProtected,
    saveTemplate,
    deletePage,
    refresh,
  } = useDocMutations();
  const { importing, importPage } = useImport();
  const importInput = useRef<HTMLInputElement>(null);
  /** The page that an imported file or a template is added below. Null is the top level. */
  const addTo = useRef<string | null>(null);
  const [addingTemplate, setAddingTemplate] = useState(false);
  const [movingToDoc, setMovingToDoc] = useState<DocPageSummary | null>(null);
  const [template, setTemplate] = useState<DocPageSummary | null>(null);
  const storeSavedPage = useStoreSavedPage();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<DocPageSummary | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [moving, setMoving] = useState<DocPageSummary | null>(null);
  const [deleting, setDeleting] = useState<DocPageSummary | null>(null);
  const editable = canEdit(doc.role) && doc.archived_at === null && !doc.is_protected;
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
    router.push(pageHref(doc.id, pageId, base));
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
    setSavingName(true);
    try {
      // If the page is open, its unsaved edits change its version.
      await findSession(page.id)?.flush();
      const { version } = await apiClient.getDocPage(page.id);
      storeSavedPage(
        await apiClient.updateDocPage(page.id, { expected_version: version, title }),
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

  function choose(parentId: string | null, what: "file" | "template") {
    addTo.current = parentId;
    if (what === "file") importInput.current?.click();
    else setAddingTemplate(true);
  }

  async function importFile(file: File | undefined) {
    const parentId = addTo.current;
    const page = file && (await importPage(doc.id, parentId, file));
    if (!page) return;
    if (parentId) expand([parentId]);
    open(page.id);
  }

  async function protect(page: DocPageSummary) {
    // Once it is protected, its edits can no longer be saved.
    if (!page.is_protected && !(await saveBefore([page.id]))) return;
    setPageProtected.mutate(
      { pageId: page.id, isProtected: !page.is_protected },
      { onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")) },
    );
  }

  async function startSavingTemplate(page: DocPageSummary) {
    if (await saveBefore([...subtreeIds(doc.pages, page.id)])) setTemplate(page);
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
          if (currentPageId && removed.has(currentPageId)) {
            router.replace(docHref(doc.id, base));
          }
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
              <ChevronRightIcon
                size={14}
                className={`transition-transform ${isCollapsed ? "" : "rotate-90"}`}
              />
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          {page.icon ? null : (
            <FileIcon size={15} className="shrink-0 text-[var(--app-text-muted)]" />
          )}
          <Link
            href={pageHref(doc.id, page.id, base)}
            aria-current={current ? "page" : undefined}
            onClick={onNavigate}
            title={page.title}
            className={`min-w-0 flex-1 truncate py-1.5 pl-1 text-sm ${
              current ? "font-semibold text-[var(--app-primary)]" : "text-[var(--app-text)]"
            }`}
          >
            {page.icon ? `${page.icon} ` : ""}
            {page.title}
            {page.is_protected ? (
              <span role="img" aria-label={t("docs.pageProtected")}>
                {" "}
                🔒
              </span>
            ) : null}
          </Link>
          <Menu shadow="md" position="bottom-end" withinPortal returnFocus>
            <Menu.Target>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                // The document can have the same title.
                aria-label={t("docs.pageMenuFor", { title: page.title })}
              >
                <DotsIcon size={15} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {editable ? (
                <>
                  <Menu.Item onClick={() => add(page.id)}>{t("docs.addSubpage")}</Menu.Item>
                  <Menu.Item onClick={() => choose(page.id, "template")}>
                    {t("docs.subpageFromTemplate")}
                  </Menu.Item>
                  <Menu.Item onClick={() => choose(page.id, "file")}>
                    {t("docs.importSubpage")}
                  </Menu.Item>
                  <Menu.Divider />
                  <Menu.Item disabled={page.is_protected} onClick={() => setRenaming(page)}>
                    {t("status.rename")}
                  </Menu.Item>
                  <Menu.Item onClick={() => void duplicate(page)}>
                    {children.length ? t("docs.duplicateWithSubpages") : t("task.duplicate")}
                  </Menu.Item>
                </>
              ) : null}
              <Menu.Item onClick={() => void copyLink(pageHref(doc.id, page.id))}>
                {t("docs.copyLink")}
              </Menu.Item>
              <Menu.Item onClick={() => void startSavingTemplate(page)}>
                {t("docs.saveTemplate")}
              </Menu.Item>
              {doc.role === "manage" && doc.archived_at === null && !doc.is_protected ? (
                <Menu.Item onClick={() => void protect(page)}>
                  {page.is_protected ? t("docs.unprotectPage") : t("docs.protectPage")}
                </Menu.Item>
              ) : null}
              <ExportItems
                onExport={(format) =>
                  void runExport({ pageId: page.id }, format, page.title, [page.id])
                }
              />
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
                  <Menu.Item
                    disabled={doc.pages.length <= 1}
                    onClick={() => setMovingToDoc(page)}
                  >
                    {t("docs.moveToDoc")}
                  </Menu.Item>
                  <Menu.Divider />
                  <Menu.Item
                    color="red"
                    disabled={doc.pages.length <= 1 || page.is_protected}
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
      {editable ? (
        <div className="flex flex-wrap gap-1">
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            onClick={() => choose(null, "template")}
          >
            {t("docs.addFromTemplate")}
          </Button>
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            loading={importing}
            onClick={() => choose(null, "file")}
          >
            {t("docs.importPage")}
          </Button>
        </div>
      ) : null}
      <input
        ref={importInput}
        type="file"
        hidden
        accept={IMPORT_TYPES}
        onChange={(event) => {
          void importFile(event.currentTarget.files?.[0]);
          // So the same file can be chosen again.
          event.currentTarget.value = "";
        }}
      />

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
      <AddTemplateModal
        opened={addingTemplate}
        submitting={addFromTemplate.isPending}
        onClose={() => setAddingTemplate(false)}
        onSubmit={(templateId) => {
          const parentId = addTo.current;
          addFromTemplate.mutate(
            { docId: doc.id, templateId, parentId },
            {
              onSuccess: (page) => {
                setAddingTemplate(false);
                if (parentId) expand([parentId]);
                open(page.id);
              },
              onError: (error) => notifyApiError(error, t("docs.couldNotAddPage")),
            },
          );
        }}
      />
      <SaveTemplateModal
        source={template && { title: template.title, boardId: doc.board_id, kind: "page" }}
        submitting={saveTemplate.isPending}
        onClose={() => setTemplate(null)}
        onSubmit={(title, boardId) =>
          template &&
          saveTemplate.mutate(
            { docId: doc.id, title, board_id: boardId, page_id: template.id },
            {
              onSuccess: () => {
                setTemplate(null);
                notifySuccess(t("docs.templateSaved", { title }));
              },
              onError: (error) => notifyApiError(error, t("docs.couldNotSaveTemplate")),
            },
          )
        }
      />
      <MoveToDocModal
        page={movingToDoc}
        docId={doc.id}
        submitting={movePageToDoc.isPending}
        onClose={() => setMovingToDoc(null)}
        onSubmit={(targetId) => {
          if (!movingToDoc) return;
          const moved = subtreeIds(doc.pages, movingToDoc.id);
          movePageToDoc.mutate(
            { pageId: movingToDoc.id, docId: targetId, parentId: null },
            {
              onSuccess: (target) => {
                setMovingToDoc(null);
                notifySuccess(t("docs.movedToDoc", { title: target.title }));
                // Stay on the open page if it was moved too.
                if (currentPageId && moved.has(currentPageId)) {
                  router.replace(pageHref(target.id, currentPageId, base));
                }
              },
              onError: (error) => notifyApiError(error, t("docs.couldNotMove")),
            },
          );
        }}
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
