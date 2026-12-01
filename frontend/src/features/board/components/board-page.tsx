import { Loader } from "@mantine/core";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/features/auth/components/auth-provider";
import { boardDocsHref } from "@/features/docs/utils/page-tree";
import { DeleteTaskDialog } from "@/features/tasks/components/delete-task-dialog";
import { TaskDetailModal } from "@/features/tasks/components/task-detail-modal";
import { TaskDialog } from "@/features/tasks/components/task-dialog";
import { ApiError } from "@/lib/api-client";
import { formatRangeLabel, todayISO } from "@/lib/dates";
import { useRouter } from "@/lib/navigation";
import { notifyApiError, notifyConflict, notifySuccess } from "@/lib/notify";
import { OPEN_TASK_EVENT, type OpenTaskDetail } from "@/lib/open-task-event";
import { readTaskViewStyle, taskPageHref } from "@/lib/task-view-style";
import { screenHeight } from "@/lib/viewport";
import { tasksByColumnFromView } from "../api/board-queries";
import { useBoard } from "../hooks/use-board";
import { useBoardMembers } from "../hooks/use-board-members";
import { useCategories } from "../hooks/use-categories";
import { useMoveTask } from "../hooks/use-move-task";
import { useTaskMutations } from "../hooks/use-task-mutations";
import { useBoardPreferences } from "../hooks/use-board-preferences";
import type {
  BoardFilters,
  BoardQueryParams,
  TaskCreate,
  TaskDetail,
  TaskSummary,
  TaskUpdate,
} from "../types";
import { applyRangeChange } from "../utils/board-range";
import {
  DEFAULT_FILTERS,
  expandRangeToInclude,
  formatMonthLabel,
  formatWeekRangeLabel,
  formatYearLabel,
  rangeForMode,
  type DateField,
  type DateRangeMode,
  type DateRangeValue,
} from "../utils/date-presets";
import { filterTasksByColumn } from "../utils/filter-tasks";
import { rangesFromPreferences, readBoardPreferences } from "../utils/board-preferences";
import { writeLastBoardId } from "../utils/last-board";
import { createSaveNotice, isTaskInDateView } from "../utils/task-visibility";
import { BoardHeader } from "./board-header";
import { BoardMembersModal } from "./board-members-modal";
import { MoveToBoardModal, type MovableTask } from "./move-to-board-modal";
import { BoardSummaryCard } from "./board-summary";
import { BoardToolbar } from "./board-toolbar";
import { KanbanBoard } from "./kanban-board";
import { NoStatusesState } from "./no-statuses-state";
import { ProgressView } from "./progress-view";
import { showSaveNotice } from "./save-notice";
import { StatusManagerModal } from "./status-manager-modal";
import { TaskTable } from "./task-table";
import { t } from "@/i18n";

// Only downloaded when the tab is opened.
const BoardDocs = lazy(() =>
  import("@/features/docs/components/board-docs").then((module) => ({ default: module.BoardDocs })),
);

interface BoardPageProps {
  boardId: string;
  initialDate: string;
  /** Show the Documents tab instead of the tasks. It has its own address. */
  showDocuments: boolean;
  /** The document and page that are open there. */
  docId: string | null;
  pageId: string | null;
}

export function BoardPage({
  boardId,
  initialDate,
  showDocuments,
  docId,
  pageId,
}: BoardPageProps) {
  const router = useRouter();
  const { prefs, updatePrefs } = useBoardPreferences(boardId);
  const defaultRange = rangeForMode(prefs.rangeMode, initialDate, prefs.anchorDate);
  const [pickerRange, setPickerRange] = useState<DateRangeValue>(defaultRange);
  const [appliedRange, setAppliedRange] = useState<DateRangeValue>(defaultRange);
  const [rangeMode, setRangeMode] = useState<DateRangeMode>(prefs.rangeMode);
  const [dateField, setDateField] = useState<DateField>(prefs.dateField);
  const [customError, setCustomError] = useState<string | null>(null);
  const [filters, setFilters] = useState<BoardFilters>({
    priorities: prefs.priorities,
    query: DEFAULT_FILTERS.query,
    categoryIds: prefs.categoryIds,
    assigneeIds: [],
  });

  useEffect(() => {
    const loaded = readBoardPreferences(boardId, window.localStorage, todayISO());
    const ranges = rangesFromPreferences(loaded, todayISO());
    setPickerRange(ranges.pickerRange);
    setAppliedRange(ranges.appliedRange);
    setRangeMode(loaded.rangeMode);
    setDateField(loaded.dateField);
    setCustomError(null);
    setFilters({
      priorities: loaded.priorities,
      query: "",
      categoryIds: loaded.categoryIds,
      assigneeIds: [],
    });
    writeLastBoardId(boardId, window.localStorage);
  }, [boardId]);

  const unbounded = rangeMode === "all";
  const startDate = appliedRange[0] || todayISO();
  const endDate = appliedRange[1] || appliedRange[0] || todayISO();
  const query: BoardQueryParams = {
    boardId,
    startDate,
    endDate,
    dateField,
    unbounded,
  };
  const dateLabel = unbounded
    ? t("filters.all")
    : rangeMode === "year" && appliedRange[0]
      ? formatYearLabel(appliedRange[0])
      : rangeMode === "month" && appliedRange[0]
        ? formatMonthLabel(appliedRange[0])
        : rangeMode === "week" && appliedRange[0] && appliedRange[1]
          ? formatWeekRangeLabel(appliedRange[0], appliedRange[1])
          : formatRangeLabel(startDate, endDate);

  const viewMode = prefs.viewMode;
  const { data, isLoading, isError, error, refetch } = useBoard(query);
  const categoriesQuery = useCategories(boardId);
  const moveTask = useMoveTask(query);
  const {
    create,
    update,
    remove,
    uploadAttachment,
    deleteAttachment,
    duplicate,
    moveToBoard,
  } = useTaskMutations(
    query,
    {
      shouldApplyToView: (task) =>
        isTaskInDateView(task, {
          startDate: unbounded ? null : startDate,
          endDate: unbounded ? null : endDate,
          unbounded,
          dateField,
        }),
    },
  );

  const [createColumnId, setCreateColumnId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<"view" | "edit">("view");
  const [deleting, setDeleting] = useState<{
    id: string;
    title: string;
    // Set when deleting a sub-task: the modal goes back to its parent.
    parentId?: string | null;
  } | null>(null);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [statusOpen, setStatusOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [moving, setMoving] = useState<MovableTask | null>(null);
  const membersQuery = useBoardMembers(boardId);
  const people = membersQuery.data?.people ?? [];
  const { user } = useAuth();
  const [statusTab, setStatusTab] = useState<"active" | "archived">("active");

  useEffect(() => {
    const task = new URLSearchParams(window.location.search).get("task");
    if (!task) return;
    if (readTaskViewStyle() === "page") {
      // Replaces this address, so Back does not open the task again.
      router.replace(taskPageHref(task));
      return;
    }
    setViewingId(task);
    setDetailMode("view");
  }, [boardId, router]);

  useEffect(() => {
    function onOpenTask(event: Event) {
      const detail = (event as CustomEvent<OpenTaskDetail>).detail;
      if (!detail || detail.boardId !== boardId) return;
      setViewingId(detail.taskId);
      setDetailMode("view");
    }
    window.addEventListener(OPEN_TASK_EVENT, onOpenTask);
    return () => window.removeEventListener(OPEN_TASK_EVENT, onOpenTask);
  }, [boardId]);

  useEffect(() => {
    // For example, after Back while a task was open.
    if (showDocuments) setViewingId(null);
  }, [showDocuments, docId, pageId]);

  function openTaskPage(taskId: string, mode: "view" | "edit" = "view") {
    // Closes the modal now: a very quick Back can return before this board has been removed.
    setViewingId(null);
    if (window.location.search) {
      // Removes `?task=` from this history entry. Otherwise, Back would return to the board and
      // open the task page again. The router's own state for the entry is kept.
      window.history.replaceState(window.history.state, "", `/boards/${boardId}`);
    }
    router.push(taskPageHref(taskId, mode));
  }

  function openDetail(task: TaskSummary, mode: "view" | "edit" = "view") {
    if (readTaskViewStyle() === "page") {
      openTaskPage(task.id, mode);
      return;
    }
    setViewingId(task.id);
    setDetailMode(mode);
  }

  const tasksByColumn = useMemo(() => {
    if (!data) return {};
    return filterTasksByColumn(tasksByColumnFromView(data), filters);
  }, [data, filters]);

  function applyMode(next: DateRangeMode) {
    setRangeMode(next);
    setCustomError(null);
    if (next === "custom") {
      const draft = appliedRange[0] && appliedRange[1] ? appliedRange : ([null, null] as DateRangeValue);
      setPickerRange(draft);
      updatePrefs({
        rangeMode: "custom",
        customRange: draft[0] && draft[1] ? draft : null,
      });
      return;
    }
    const range = rangeForMode(next, todayISO(), todayISO());
    setPickerRange(range);
    setAppliedRange(range);
    updatePrefs({ rangeMode: next, customRange: null, anchorDate: range[0] });
  }

  function resetFilters() {
    const range = rangeForMode("month", todayISO());
    setRangeMode("month");
    setDateField("due_date");
    setPickerRange(range);
    setAppliedRange(range);
    setCustomError(null);
    setFilters({
      priorities: [],
      query: "",
      categoryIds: [],
      assigneeIds: [],
    });
    updatePrefs({
      rangeMode: "month",
      dateField: "due_date",
      priorities: [],
      categoryIds: [],
      customRange: null,
      anchorDate: range[0],
    });
  }

  async function uploadPending(taskId: string, files: File[]) {
    const failures: string[] = [];
    for (const file of files) {
      try {
        await uploadAttachment.mutateAsync({ taskId, file });
      } catch (err) {
        failures.push(
          `${file.name}: ${err instanceof Error ? err.message : t("boardPage.uploadFailed")}`,
        );
      }
    }
    setUploadErrors(failures);
  }

  function notifyTaskSaved(task: TaskDetail) {
    const notice = createSaveNotice(
      task,
      {
        startDate: unbounded ? null : startDate,
        endDate: unbounded ? null : endDate,
        unbounded,
        dateField,
      },
      filters,
    );
    showSaveNotice(notice, () => viewSavedTaskRef.current(notice.jumpDate));
  }

  async function handleCreate(
    payload: TaskCreate,
    pendingFiles: File[],
    existingId?: string,
  ) {
    if (existingId) {
      const updated = await update.mutateAsync({
        taskId: existingId,
        payload: {
          title: payload.title,
          description: payload.description,
          content: payload.content,
          start_date: payload.start_date,
          due_date: payload.due_date,
          priority: payload.priority,
          category_id: payload.category_id,
          links: payload.links,
          remind_at: payload.remind_at,
          assignee_ids: payload.assignee_ids,
        },
      });
      if (pendingFiles.length) {
        await uploadPending(existingId, pendingFiles);
      }
      notifyTaskSaved(updated);
      return updated;
    }
    const created = await create.mutateAsync(payload);
    if (pendingFiles.length) {
      await uploadPending(created.id, pendingFiles);
    }
    notifyTaskSaved(created);
    return created;
  }

  async function handleUpdate(payload: TaskCreate, pendingFiles: File[]) {
    if (!viewingId) {
      throw new Error(t("boardPage.taskNotLoaded"));
    }
    const changes: TaskUpdate = {
      title: payload.title,
      description: payload.description,
      content: payload.content,
      start_date: payload.start_date,
      due_date: payload.due_date,
      priority: payload.priority,
      category_id: payload.category_id,
      links: payload.links,
      remind_at: payload.remind_at,
      assignee_ids: payload.assignee_ids,
    };
    const updated = await update.mutateAsync({ taskId: viewingId, payload: changes });
    if (pendingFiles.length) {
      await uploadPending(viewingId, pendingFiles);
    }
    // Sub-tasks never show on the board, so there is no card to point at.
    if (!updated.parent) notifyTaskSaved(updated);
    return updated;
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await remove.mutateAsync({ taskId: deleting.id });
    } catch (err) {
      notifyApiError(err, t("boardPage.couldNotDelete"));
      return;
    }
    if (viewingId === deleting.id) setViewingId(deleting.parentId ?? null);
    setDeleting(null);
    notifySuccess(t("status.deleted", { name: deleting.title }));
  }

  async function handleDuplicate(taskId: string) {
    try {
      const copy = await duplicate.mutateAsync(taskId);
      notifySuccess(t("boardPage.created", { title: copy.title }));
    } catch (err) {
      notifyApiError(err, t("boardPage.couldNotDuplicate"));
    }
  }

  function startMove(task: {
    id: string;
    title: string;
    assignees?: MovableTask["assignees"];
  }) {
    setMoving({
      id: task.id,
      title: task.title,
      assignees: task.assignees ?? [],
    });
  }

  async function handleMoveToBoard(boardIdTarget: string, columnId: string | null) {
    if (!moving) return;
    try {
      const moved = await moveToBoard.mutateAsync({ taskId: moving.id, boardId: boardIdTarget, columnId });
      if (viewingId === moving.id) setViewingId(null);
      setMoving(null);
      const kept = new Set((moved.assignees ?? []).map((person) => person.id));
      const dropped = (moving.assignees ?? []).filter((person) => !kept.has(person.id));
      notifySuccess(
        dropped.length
          ? t("boardPage.movedAndUnassigned", {
              title: moved.title,
              names: dropped.map((person) => person.display_name).join(", "),
            })
          : t("boardPage.moved", { title: moved.title }),
      );
    } catch (err) {
      notifyApiError(err, t("boardPage.couldNotMove"));
    }
  }

  async function handleAssign(task: TaskSummary, userIds: string[]) {
    try {
      await update.mutateAsync({ taskId: task.id, payload: { assignee_ids: userIds } });
    } catch (err) {
      notifyApiError(err, t("boardPage.couldNotUpdateAssignees"));
    }
  }

  async function handleMoveStatus(task: TaskSummary, columnId: string) {
    if (columnId === task.column_id) return;
    try {
      await moveTask.mutateAsync({
        taskId: task.id,
        payload: {
          target_column_id: columnId,
          expected_version: task.version,
        },
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        notifyConflict();
        return;
      }
      notifyApiError(err, t("task.couldNotChangeStatus"));
    }
  }

  function viewSavedTask(jumpDate: string) {
    const next = expandRangeToInclude(unbounded ? [null, null] : appliedRange, jumpDate);
    setRangeMode("custom");
    setPickerRange(next);
    setAppliedRange(next);
    updatePrefs({ rangeMode: "custom", customRange: next, anchorDate: next[0] });
  }
  // The notification outlives this render, so its button must use the latest date range.
  const viewSavedTaskRef = useRef(viewSavedTask);
  viewSavedTaskRef.current = viewSavedTask;

  const hasStatuses = (data?.columns.length ?? 0) > 0;
  const showEmptyStatuses = Boolean(data && !hasStatuses && !showDocuments);
  const shownTasks = showDocuments ? null : viewMode;
  const isOwner = (data?.role ?? "owner") === "owner";
  const memberCount = Math.max((membersQuery.data?.people.length ?? 1) - 1, 0);

  useEffect(() => {
    // The Documents tab has its own titles.
    if (showDocuments) return;
    const name = data?.name;
    document.title = name ? t("boardPage.documentTitle", { name }) : t("common.appName");
    return () => {
      document.title = t("common.appName");
    };
  }, [data?.name, showDocuments]);

  return (
    <div
      className="flex min-h-0 flex-col overflow-hidden bg-[var(--app-bg)] text-[var(--app-text)]"
      style={{ height: screenHeight(100), maxHeight: screenHeight(100) }}
    >
      <BoardHeader
        boardName={data?.name ?? t("board.board")}
        boardColor={data?.color}
        boardIcon={data?.icon_name}
        timezone={data?.timezone}
        viewMode={showDocuments ? "documents" : viewMode}
        onViewModeChange={(mode) => {
          if (mode === "documents") {
            router.push(boardDocsHref(boardId));
            return;
          }
          updatePrefs({ viewMode: mode });
          if (showDocuments) router.push(`/boards/${boardId}`);
        }}
        isDocumentOpen={docId !== null}
        onQuickAdd={() => setCreateColumnId(data?.columns[0]?.id ?? null)}
        onManageStatuses={() => {
          setStatusTab("active");
          setStatusOpen(true);
        }}
        onShare={() => setShareOpen(true)}
        isOwner={isOwner}
        memberCount={memberCount}
        quickAddDisabled={!hasStatuses}
      />
      {showDocuments ? null : (
      <BoardToolbar
        range={pickerRange}
        onRangeChange={(next) => {
          if (rangeMode === "custom") {
            const result = applyRangeChange(next, appliedRange);
            setPickerRange(result.pickerRange);
            return;
          }
          setPickerRange(next);
          setAppliedRange(next);
          updatePrefs({ rangeMode, customRange: null, anchorDate: next[0] });
        }}
        rangeMode={rangeMode}
        onRangeModeChange={applyMode}
        dateField={dateField}
        onDateFieldChange={(next) => {
          setDateField(next);
          updatePrefs({ dateField: next });
        }}
        filters={filters}
        onFiltersChange={(next) => {
          setFilters(next);
          updatePrefs({ priorities: next.priorities, categoryIds: next.categoryIds });
        }}
        categories={categoriesQuery.data ?? []}
        people={people}
        currentUserId={user?.id}
        onReset={resetFilters}
        customError={customError}
        onCustomError={setCustomError}
        onApplyCustom={(range) => {
          setPickerRange(range);
          setAppliedRange(range);
          updatePrefs({ rangeMode: "custom", customRange: range, anchorDate: range[0] });
        }}
      />
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">

      {showDocuments ? null : data ? (
        <BoardSummaryCard
          summary={data.summary}
          dateLabel={dateLabel}
          loading={isLoading}
          truncated={data.truncated}
          taskLimit={data.task_limit}
        />
      ) : (
        <BoardSummaryCard
          summary={{ total: 0, completed: 0, remaining: 0 }}
          dateLabel={dateLabel}
          loading
        />
      )}

      {uploadErrors.length ? (
        <div className="mx-auto mb-4 max-w-[1400px] px-4 text-sm sm:px-6">
          <div className="rounded-xl border border-amber-300/70 bg-amber-50 px-4 py-3 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
            {t("boardPage.uploadFailures")}
            <ul className="mt-1 list-disc pl-5">
              {uploadErrors.map((msg) => (
                <li key={msg}>{msg}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {isError ? (
        <div
          className="mx-auto mb-4 max-w-[1400px] px-4 sm:px-6"
          role="alert"
        >
          <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-100">
            {error instanceof Error ? error.message : t("boardPage.failedToLoad")}
            <button
              type="button"
              className="ml-2 font-medium underline"
              onClick={() => void refetch()}
            >
              {t("common.retry")}
            </button>
          </div>
        </div>
      ) : null}

      {isLoading && !data && !showDocuments ? (
        <div className="mx-auto max-w-[1400px] px-4 py-16 text-center text-[var(--app-text-muted)] sm:px-6">
          {t("boardPage.loading")}
        </div>
      ) : null}

      {showEmptyStatuses && !isOwner ? (
        <div className="mx-auto max-w-[1400px] px-4 py-16 text-center text-[var(--app-text-muted)] sm:px-6">
          {t("boardPage.noStatusesForMember")}
        </div>
      ) : null}

      {showEmptyStatuses && isOwner ? (
        <NoStatusesState
          onCreate={() => {
            setStatusTab("active");
            setStatusOpen(true);
          }}
        />
      ) : null}

      {data && hasStatuses && shownTasks === "board" ? (
        <KanbanBoard
          query={query}
          columns={data.columns}
          tasksByColumn={tasksByColumn}
          onAdd={setCreateColumnId}
          onOpenDetail={openDetail}
          onDelete={(task) =>
            setDeleting({
              id: task.id,
              title: task.title,
            })
          }
          canManageStatuses={isOwner}
          people={people}
          onAssign={(task, userIds) => void handleAssign(task, userIds)}
          onDuplicate={(task) => void handleDuplicate(task.id)}
          onMoveToBoard={startMove}
        />
      ) : null}

      {data && hasStatuses && shownTasks === "table" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <TaskTable
            columns={data.columns}
            tasksByColumn={tasksByColumn}
            onOpenDetail={openDetail}
            onMoveStatus={(task, columnId) => void handleMoveStatus(task, columnId)}
          />
        </div>
      ) : null}

      {data && hasStatuses && shownTasks === "progress" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ProgressView columns={data.columns} tasksByColumn={tasksByColumn} />
        </div>
      ) : null}

      {/* A document can be shared with someone who cannot open its board. This then opens it
          on the main Documents page. */}
      {showDocuments && (data || isLoading || docId) ? (
        <Suspense fallback={<Loader className="mx-auto my-10" />}>
          <BoardDocs
            boardId={boardId}
            boardName={data?.name}
            docId={docId}
            pageId={pageId}
          />
        </Suspense>
      ) : null}
      </div>

      <TaskDialog
        open={createColumnId !== null}
        title={t("boardPage.addTask")}
        boardId={boardId}
        columnId={createColumnId ?? data?.columns[0]?.id ?? ""}
        dueDate={todayISO()}
        submitting={create.isPending || uploadAttachment.isPending || update.isPending}
        onClose={() => setCreateColumnId(null)}
        onSubmit={handleCreate}
        onUploadFile={async (taskId, file) =>
          uploadAttachment.mutateAsync({ taskId, file })
        }
        onPatchContent={async (taskId, content) => {
          await update.mutateAsync({ taskId, payload: { content } });
        }}
      />

      <TaskDetailModal
        taskId={viewingId}
        mode={detailMode}
        boardId={boardId}
        query={query}
        columns={data?.columns ?? []}
        submitting={update.isPending || uploadAttachment.isPending}
        onModeChange={setDetailMode}
        onClose={() => setViewingId(null)}
        onOpenTask={setViewingId}
        onSwitchView={openTaskPage}
        onSubmit={handleUpdate}
        onUploadFile={async (taskId, file) =>
          uploadAttachment.mutateAsync({ taskId, file })
        }
        onPatchContent={async (taskId, content) => {
          await update.mutateAsync({ taskId, payload: { content } });
        }}
        onDeleteAttachment={async (attachmentId) => {
          if (!viewingId) return;
          await deleteAttachment.mutateAsync({ taskId: viewingId, attachmentId });
        }}
        onDelete={(taskId, title, meta) => {
          setDeleting({
            id: taskId,
            title,
            parentId: meta?.parentId ?? null,
          });
        }}
        onDuplicate={(task) => void handleDuplicate(task.id)}
        onMoveToBoard={startMove}
      />

      <MoveToBoardModal
        task={moving}
        currentBoardId={boardId}
        submitting={moveToBoard.isPending}
        onClose={() => setMoving(null)}
        onMove={(target, columnId) => void handleMoveToBoard(target, columnId)}
      />

      <DeleteTaskDialog
        open={deleting !== null}
        taskTitle={deleting?.title ?? ""}
        submitting={remove.isPending}
        onClose={() => setDeleting(null)}
        onConfirm={() => void handleDelete()}
      />

      {isOwner ? (
        <StatusManagerModal
          opened={statusOpen}
          onClose={() => setStatusOpen(false)}
          boardId={boardId}
          initialTab={statusTab}
        />
      ) : null}
      <BoardMembersModal
        boardId={boardId}
        boardName={data?.name ?? t("board.board")}
        opened={shareOpen}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}
