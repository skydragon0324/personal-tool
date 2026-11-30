import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { TiptapJSON } from "@/features/board/types";
import { statusHeaderClass } from "@/features/board/utils/status-colors";
import { t } from "@/i18n";
import { useOpenTask } from "@/lib/use-open-task";

import { useTaskReferences } from "../hooks/use-docs";
import type { TaskReference } from "../types";
import { referencedTaskIds } from "../utils/doc-content";

interface TaskReferences {
  get: (taskId: string) => TaskReference | undefined;
  /** False until the tasks have loaded, so they are not shown as unavailable too early. */
  loaded: boolean;
}

const TaskReferencesContext = createContext<TaskReferences>({
  get: () => undefined,
  loaded: false,
});

/** Loads the tasks referenced in `content` together, for the references shown inside. */
export function TaskReferencesProvider({
  content,
  children,
}: {
  content: TiptapJSON | null;
  children: ReactNode;
}) {
  const ids = useMemo(() => referencedTaskIds(content), [content]);
  const { data, isPlaceholderData, isError } = useTaskReferences(ids);
  const value = useMemo<TaskReferences>(
    () => ({
      get: (taskId) => data?.get(taskId),
      loaded: data !== undefined && !isPlaceholderData && !isError,
    }),
    [data, isPlaceholderData, isError],
  );
  return <TaskReferencesContext.Provider value={value}>{children}</TaskReferencesContext.Provider>;
}

/**
 * A task in a page. Its title and status always come from the task, and only its id is stored, so
 * people who cannot open the task learn nothing about it.
 */
export function TaskReferenceView({ node, selected }: NodeViewProps) {
  const { get, loaded } = useContext(TaskReferencesContext);
  const openTask = useOpenTask();
  const task = get(String(node.attrs.taskId));
  const frame = `inline-flex max-w-full items-center gap-1.5 rounded-md border bg-[var(--app-surface-muted)] px-1.5 align-baseline text-sm ${
    selected ? "border-[var(--app-primary)]" : "border-[var(--app-border)]"
  }`;

  return (
    <NodeViewWrapper as="span" className="inline">
      {task ? (
        <button
          type="button"
          className={`${frame} font-medium text-[var(--app-text)] hover:border-[var(--app-primary)]`}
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
          {loaded ? t("docs.taskUnavailable") : t("common.loading")}
        </span>
      )}
    </NodeViewWrapper>
  );
}
