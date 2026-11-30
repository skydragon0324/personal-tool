import { Menu, Select } from "@mantine/core";
import { useMemo } from "react";

import { t } from "@/i18n";

import type { BoardColumn, BoardPerson, TaskSummary, TasksByColumn } from "../types";
import { BOARD_CONTENT_GUTTER } from "../utils/board-layout";
import { flattenVisibleTasks } from "../utils/progress-stats";
import { AssigneeAvatars } from "./assignee-avatars";
import { AssigneeMenuItems } from "./assignee-menu-items";
import { PersonIcon } from "./board-ui-icons";

interface TaskPageViewProps {
  columns: BoardColumn[];
  /** The same filtered tasks the other views show. */
  tasksByColumn: TasksByColumn;
  people: BoardPerson[];
  onOpenDetail: (task: TaskSummary, mode?: "view" | "edit") => void;
  onMoveStatus: (task: TaskSummary, columnId: string) => void;
  onAssign: (task: TaskSummary, userIds: string[]) => void;
}

/** The board's tasks as a page to read, in the same order as the Board view: by status, top to bottom. */
export function TaskPageView({
  columns,
  tasksByColumn,
  people,
  onOpenDetail,
  onMoveStatus,
  onAssign,
}: TaskPageViewProps) {
  const tasks = useMemo(() => flattenVisibleTasks(columns, tasksByColumn), [columns, tasksByColumn]);
  const statuses = useMemo(
    () => columns.map((column) => ({ value: column.id, label: column.name })),
    [columns],
  );

  return (
    <div className={`${BOARD_CONTENT_GUTTER} pb-8`}>
      <div className="mx-auto max-w-3xl rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] px-5 sm:px-10">
        {tasks.length ? (
          <ul className="m-0 list-none divide-y divide-[var(--app-border)] p-0">
            {tasks.map((task) => (
              <li key={task.id} className="py-6">
                <h2 className="m-0 font-display text-xl font-semibold leading-snug">
                  <button
                    type="button"
                    className={`max-w-full break-words text-left text-[var(--app-text)] hover:text-[var(--app-primary)] ${
                      task.statusIsDone ? "line-through decoration-[var(--app-text-muted)]" : ""
                    }`}
                    onClick={() => onOpenDetail(task, "view")}
                  >
                    {task.title}
                  </button>
                </h2>
                {task.content_preview ? (
                  <p className="m-0 mt-2 break-words leading-relaxed text-[var(--app-text-muted)]">
                    {task.content_preview}
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <Select
                    aria-label={t("board.statusFor", { title: task.title })}
                    data={statuses}
                    value={task.column_id}
                    onChange={(value) => {
                      if (value) onMoveStatus(task, value);
                    }}
                    allowDeselect={false}
                    size="xs"
                    className="w-40 max-w-full"
                  />
                  <Menu shadow="md" position="bottom-start" withinPortal>
                    <Menu.Target>
                      <button
                        type="button"
                        aria-label={t("board.assigneesFor", {
                          title: task.title,
                          names:
                            task.assignees?.map((person) => person.display_name).join(", ") ||
                            t("filters.unassigned"),
                        })}
                        className="flex min-h-8 items-center gap-2 rounded-md px-1 text-xs text-[var(--app-text-muted)] hover:bg-[var(--app-surface-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--app-primary)]"
                      >
                        {task.assignees?.length ? (
                          <AssigneeAvatars people={task.assignees} size={26} max={4} />
                        ) : (
                          <>
                            <PersonIcon size={15} />
                            {t("filters.unassigned")}
                          </>
                        )}
                      </button>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <AssigneeMenuItems task={task} people={people} onAssign={onAssign} />
                    </Menu.Dropdown>
                  </Menu>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 py-16 text-center text-sm text-[var(--app-text-muted)]">
            {t("progress.noMatches")}
          </p>
        )}
      </div>
    </div>
  );
}
