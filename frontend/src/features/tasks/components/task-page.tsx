import { Button, Group, Loader, Text } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { DiscardChangesModal } from "@/components/discard-changes-modal";
import Link from "@/components/link";
import { taskKeys } from "@/features/board/api/board-queries";
import {
  MoveToBoardModal,
  type MovableTask,
} from "@/features/board/components/move-to-board-modal";
import { useBoards } from "@/features/board/hooks/use-boards";
import { useColumns } from "@/features/board/hooks/use-columns";
import { useTaskMutations } from "@/features/board/hooks/use-task-mutations";
import type { BoardColumn, BoardQueryParams, TaskCreate, TaskDetail } from "@/features/board/types";
import { PageHeader } from "@/features/shell/components/page-header";
import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { todayISO } from "@/lib/dates";
import { useLeaveGuard, useRouter } from "@/lib/navigation";
import { notifyApiError, notifySuccess } from "@/lib/notify";
import { taskModalHref, taskPageHref } from "@/lib/task-view-style";
import { setUnsavedChanges } from "@/lib/unsaved-changes";

import { DeleteTaskDialog } from "./delete-task-dialog";
import { TaskDetailView } from "./task-detail-modal";

/** One task as a full page. It has everything the task modal has. */
export function TaskPage({ taskId }: { taskId: string }) {
  // The address has no board, so look up where the task is now. This also checks access to it. The
  // key is below the task's key, so refreshing the task (for example, after a move) refreshes it.
  const location = useQuery({
    queryKey: [...taskKeys.detail(taskId), "location"],
    queryFn: async () => (await apiClient.getTaskReferences([taskId]))[0] ?? null,
    staleTime: 0,
  });

  const title = location.data?.title;
  useEffect(() => {
    document.title = title ? `${title} · ${t("common.appName")}` : t("common.appName");
    return () => {
      document.title = t("common.appName");
    };
  }, [title]);

  if (location.data) {
    return (
      <LoadedTaskPage
        taskId={taskId}
        boardId={location.data.board_id}
        locating={location.isFetching}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={t("tasks.taskDetails")} />
      {location.isLoading ? (
        <Group justify="center" py="xl">
          <Loader />
        </Group>
      ) : (
        <div className="flex flex-col items-center gap-3 px-4 py-20 text-center" role="alert">
          <Text>{location.isError ? t("tasks.failedToLoad") : t("tasks.notAvailable")}</Text>
          <Group>
            {location.isError ? (
              <Button variant="light" onClick={() => void location.refetch()}>
                {t("common.retry")}
              </Button>
            ) : null}
            <Button component={Link} href="/boards" variant="default">
              {t("shell.boards")}
            </Button>
          </Group>
        </div>
      )}
    </div>
  );
}

function LoadedTaskPage({
  taskId,
  boardId,
  locating,
}: {
  taskId: string;
  boardId: string;
  /** Checking whether the task has moved to another board. */
  locating: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const leaveGuard = useLeaveGuard();
  const today = todayISO();
  const query: BoardQueryParams = {
    boardId,
    startDate: today,
    endDate: today,
    dateField: "due_date",
    unbounded: true,
  };
  const board = useBoards().data?.find((item) => item.id === boardId);
  const columnsQuery = useColumns(boardId);
  const columns = useMemo<BoardColumn[]>(
    () => (columnsQuery.data ?? []).map((column) => ({ ...column, tasks: [] })),
    [columnsQuery.data],
  );
  const { update, remove, uploadAttachment, deleteAttachment, duplicate, moveToBoard } =
    useTaskMutations(query);
  const [deleting, setDeleting] = useState<{
    id: string;
    title: string;
    parentId: string | null;
  } | null>(null);
  const [moving, setMoving] = useState<MovableTask | null>(null);
  const boardHref = `/boards/${boardId}`;

  async function save(payload: TaskCreate, pendingFiles: File[]): Promise<TaskDetail> {
    const saved = await update.mutateAsync({
      taskId,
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
    for (const file of pendingFiles) {
      try {
        await uploadAttachment.mutateAsync({ taskId, file });
      } catch (error) {
        // The task itself is saved, so carry on with the other files.
        notifyApiError(error, t("boardPage.uploadFailed"));
      }
    }
    return saved;
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await remove.mutateAsync({ taskId: deleting.id });
    } catch (error) {
      notifyApiError(error, t("boardPage.couldNotDelete"));
      return;
    }
    notifySuccess(t("status.deleted", { name: deleting.title }));
    setDeleting(null);
    // A deleted subtask in this task's list leaves this page open.
    if (deleting.id !== taskId) return;
    router.replace(deleting.parentId ? taskPageHref(deleting.parentId) : boardHref);
  }

  async function duplicateTask(task: TaskDetail) {
    try {
      const copy = await duplicate.mutateAsync(task.id);
      notifySuccess(t("boardPage.created", { title: copy.title }));
    } catch (error) {
      notifyApiError(error, t("boardPage.couldNotDuplicate"));
    }
  }

  async function confirmMove(targetBoardId: string, columnId: string | null) {
    if (!moving) return;
    try {
      const moved = await moveToBoard.mutateAsync({
        taskId: moving.id,
        boardId: targetBoardId,
        columnId,
      });
      // The page stays open, so load the new board's name and statuses.
      void queryClient.invalidateQueries({ queryKey: taskKeys.detail(taskId) });
      const kept = new Set((moved.assignees ?? []).map((person) => person.id));
      const dropped = (moving.assignees ?? []).filter((person) => !kept.has(person.id));
      setMoving(null);
      notifySuccess(
        dropped.length
          ? t("boardPage.movedAndUnassigned", {
              title: moved.title,
              names: dropped.map((person) => person.display_name).join(", "),
            })
          : t("boardPage.moved", { title: moved.title }),
      );
    } catch (error) {
      notifyApiError(error, t("boardPage.couldNotMove"));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TaskDetailView
        layout="page"
        pageHeader={(viewSwitch) => (
          <PageHeader title={t("tasks.taskDetails")} description={board?.name}>
            {viewSwitch}
            <Button component={Link} href={boardHref} variant="default">
              {t("tasks.openBoard")}
            </Button>
          </PageHeader>
        )}
        taskId={taskId}
        mode={router.query.edit ? "edit" : "view"}
        boardId={boardId}
        query={query}
        columns={columns}
        columnsLoading={locating || columnsQuery.isPending}
        submitting={update.isPending || uploadAttachment.isPending}
        onModeChange={(mode) => {
          // So reloading the page does not start editing again.
          if (mode === "view" && router.query.edit) router.replace(taskPageHref(taskId));
        }}
        onClose={() => router.push(boardHref)}
        onSwitchView={(id) => router.replace(taskModalHref(boardId, id))}
        onDirtyChange={setUnsavedChanges}
        onOpenTask={(id) => router.push(taskPageHref(id))}
        onSubmit={save}
        onUploadFile={(id, file) => uploadAttachment.mutateAsync({ taskId: id, file })}
        onPatchContent={async (id, content) => {
          await update.mutateAsync({ taskId: id, payload: { content } });
        }}
        onDeleteAttachment={(attachmentId) =>
          deleteAttachment.mutateAsync({ taskId, attachmentId })
        }
        onDelete={(id, title, meta) =>
          setDeleting({ id, title, parentId: meta?.parentId ?? null })
        }
        onDuplicate={(task) => void duplicateTask(task)}
        onMoveToBoard={(task) =>
          setMoving({ id: task.id, title: task.title, assignees: task.assignees ?? [] })
        }
      />

      <MoveToBoardModal
        task={moving}
        currentBoardId={boardId}
        submitting={moveToBoard.isPending}
        onClose={() => setMoving(null)}
        onMove={(target, columnId) => void confirmMove(target, columnId)}
      />
      <DeleteTaskDialog
        open={deleting !== null}
        taskTitle={deleting?.title ?? ""}
        submitting={remove.isPending}
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      />
      <DiscardChangesModal
        opened={leaveGuard.blocked}
        onKeepEditing={leaveGuard.stay}
        onDiscard={leaveGuard.leave}
      />
    </div>
  );
}
