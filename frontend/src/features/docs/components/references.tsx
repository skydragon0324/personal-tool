import type { Editor } from "@tiptap/core";
import { NodeViewWrapper, useEditorState, type NodeViewProps } from "@tiptap/react";
import { createContext, useContext, useMemo, type ReactNode } from "react";

import Link from "@/components/link";
import { statusHeaderClass } from "@/features/board/utils/status-colors";
import { t } from "@/i18n";
import { useOpenTask } from "@/lib/use-open-task";

import { useDocsBase } from "../hooks/use-docs-base";
import { usePageReferences, useTaskReferences } from "../hooks/use-docs";
import type { PageReference, TaskReference } from "../types";
import { referencedIds } from "../utils/doc-content";
import { pageHref } from "../utils/page-tree";

// Only ids are stored in a page. Titles and statuses always come from the task or page itself, so
// people who cannot open it learn nothing about it.

interface References {
  task: (id: string) => TaskReference | undefined;
  page: (id: string) => PageReference | undefined;
  /** False until they have loaded, so they are not shown as unavailable too early. */
  tasksLoaded: boolean;
  pagesLoaded: boolean;
}

const ReferencesContext = createContext<References>({
  task: () => undefined,
  page: () => undefined,
  tasksLoaded: false,
  pagesLoaded: false,
});

function useIds(editor: Editor | null, type: "taskReference" | "pageReference"): string[] {
  const key = useEditorState({
    editor,
    // As text, so it only counts as changed when the ids are different.
    selector: ({ editor: current }) =>
      current && !current.isDestroyed ? referencedIds(current.getJSON(), type).join(",") : "",
  });
  return useMemo(() => (key ? key.split(",") : []), [key]);
}

/** Loads everything the editor's content refers to together, and keeps it up to date. */
export function ReferencesProvider({
  editor,
  children,
}: {
  editor: Editor | null;
  children: ReactNode;
}) {
  const tasks = useTaskReferences(useIds(editor, "taskReference"));
  const pages = usePageReferences(useIds(editor, "pageReference"));
  const value = useMemo<References>(
    () => ({
      task: (id) => tasks.data?.get(id),
      page: (id) => pages.data?.get(id),
      tasksLoaded: tasks.data !== undefined && !tasks.isPlaceholderData && !tasks.isError,
      pagesLoaded: pages.data !== undefined && !pages.isPlaceholderData && !pages.isError,
    }),
    [
      tasks.data,
      tasks.isPlaceholderData,
      tasks.isError,
      pages.data,
      pages.isPlaceholderData,
      pages.isError,
    ],
  );
  return <ReferencesContext.Provider value={value}>{children}</ReferencesContext.Provider>;
}

function frameClass(selected: boolean): string {
  return `inline-flex max-w-full items-center gap-1.5 rounded-md border bg-[var(--app-surface-muted)] px-1.5 align-baseline text-[0.93em] no-underline ${
    selected ? "border-[var(--app-primary)]" : "border-[var(--app-border)]"
  }`;
}

const LINK_CLASS = "font-medium text-[var(--app-text)] hover:border-[var(--app-primary)]";

/** A task, with its current title and status. */
export function TaskReferenceView({ node, selected }: NodeViewProps) {
  const { task: findTask, tasksLoaded } = useContext(ReferencesContext);
  const openTask = useOpenTask();
  const task = findTask(String(node.attrs.taskId));
  const frame = frameClass(selected);

  return (
    <NodeViewWrapper as="span" className="inline">
      {task ? (
        <button
          type="button"
          className={`${frame} ${LINK_CLASS}`}
          onClick={() => openTask(task.board_id, task.id)}
          aria-label={t("docs.openTask", { title: task.title, status: task.status_name })}
          title={t("docs.openTask", { title: task.title, status: task.status_name })}
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${statusHeaderClass(task.status_color)}`}
            aria-hidden
          />
          <span className={`min-w-0 break-words text-left ${task.is_done ? "line-through" : ""}`}>
            {task.title}
          </span>
          <span className="shrink-0 text-xs font-normal text-[var(--app-text-muted)]">
            {task.status_name}
          </span>
        </button>
      ) : (
        <span className={`${frame} text-[var(--app-text-muted)]`}>
          {tasksLoaded ? t("docs.taskUnavailable") : t("common.loading")}
        </span>
      )}
    </NodeViewWrapper>
  );
}

/** A page, with its current title. The link also works after the page is moved or renamed. */
export function PageReferenceView({ node, selected }: NodeViewProps) {
  const { page: findPage, pagesLoaded } = useContext(ReferencesContext);
  const base = useDocsBase();
  const page = findPage(String(node.attrs.pageId));
  const frame = frameClass(selected);

  return (
    <NodeViewWrapper as="span" className="inline">
      {page ? (
        <Link
          href={pageHref(page.doc_id, page.id, base)}
          draggable={false}
          className={`${frame} ${LINK_CLASS}`}
          title={page.doc_title}
        >
          <span aria-hidden>{page.icon ?? "📄"}</span>
          <span className="min-w-0 break-words">{page.title}</span>
        </Link>
      ) : (
        <span className={`${frame} text-[var(--app-text-muted)]`}>
          {pagesLoaded ? t("docEditor.pageUnavailable") : t("common.loading")}
        </span>
      )}
    </NodeViewWrapper>
  );
}
