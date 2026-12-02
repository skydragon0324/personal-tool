import { Alert, Button, Group, Loader, Menu, Modal, SegmentedControl, Text, Tooltip } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { DiscardChangesModal } from "@/components/discard-changes-modal";
import type {
  BoardColumn,
  BoardQueryParams,
  TaskCreate,
  TaskDetail,
  TiptapJSON,
} from "@/features/board/types";
import { taskKeys } from "@/features/board/api/board-queries";
import { AssigneeAvatars } from "@/features/board/components/assignee-avatars";
import { useTaskDetail } from "@/features/board/hooks/use-task-detail";
import { statusHeaderClass } from "@/features/board/utils/status-colors";
import { TaskDocPages } from "@/features/docs/components/task-doc-pages";
import { t } from "@/i18n";
import { formatDateTime, formatTaskPeriod } from "@/lib/dates";
import { writeTaskViewStyle, type TaskViewStyle } from "@/lib/task-view-style";
import { screenHeight } from "@/lib/viewport";
import { subtaskProgressLabel } from "../hooks/use-subtasks";
import { galleryIndexOf, taskGalleryImages } from "../utils/gallery-images";
import { CategoryBadge } from "./category-badge";
import { ImageGallery } from "./image-gallery";
import { PriorityBadge } from "./priority-badge";
import { SubtaskList } from "./subtask-list";
import { TaskContentViewer } from "./task-content-viewer";
import { TaskForm } from "./task-form";
import { TaskHistory } from "./task-history";

interface TaskDetailProps {
  layout: TaskViewStyle;
  taskId: string | null;
  mode: "view" | "edit";
  boardId: string;
  query: BoardQueryParams;
  columns: BoardColumn[];
  /** The columns may still be for another board, or not loaded, so a missing status is not an error. */
  columnsLoading?: boolean;
  submitting?: boolean;
  onModeChange: (mode: "view" | "edit") => void;
  onClose: () => void;
  /** Show another task the same way (a sub-task, or a sub-task's parent). */
  onOpenTask: (taskId: string) => void;
  /** Show this task the other way (modal or page). The choice is already saved. */
  onSwitchView?: (taskId: string) => void;
  /** The page's header. It must show the Modal/Page switch it is given. */
  pageHeader?: (viewSwitch: ReactNode) => ReactNode;
  /** Called at once when the edit form gains or loses unsaved edits. Must not change between renders. */
  onDirtyChange?: (dirty: boolean) => void;
  onSubmit: (payload: TaskCreate, pendingFiles: File[], existingId?: string) => Promise<TaskDetail>;
  onUploadFile?: (taskId: string, file: File) => Promise<{ download_url: string | null }>;
  onPatchContent?: (taskId: string, content: TiptapJSON) => Promise<void>;
  onDeleteAttachment?: (attachmentId: string) => Promise<void>;
  onDelete: (
    taskId: string,
    title: string,
    meta?: { parentId?: string | null },
  ) => void;
  onDuplicate?: (task: TaskDetail) => void;
  onMoveToBoard?: (task: TaskDetail) => void;
}

/** A task's details and edit form, in a modal. */
export function TaskDetailModal(props: Omit<TaskDetailProps, "layout" | "pageHeader">) {
  return <TaskDetailView {...props} layout="modal" />;
}

/** A task's details and edit form. The modal and the task page share it, so both can do the same. */
export function TaskDetailView({
  layout,
  taskId,
  mode,
  boardId,
  query,
  columns,
  columnsLoading = false,
  submitting,
  onModeChange,
  onClose,
  onOpenTask,
  onSwitchView,
  pageHeader,
  onDirtyChange,
  onSubmit,
  onUploadFile,
  onPatchContent,
  onDeleteAttachment,
  onDelete,
  onDuplicate,
  onMoveToBoard,
}: TaskDetailProps) {
  const queryClient = useQueryClient();
  const detailQuery = useTaskDetail(taskId);
  const task = detailQuery.data ?? null;

  // Some changes update the cached task directly instead of refetching it; refresh the history
  // whenever the task data changes so it always lists the latest change.
  const detailUpdatedAt = detailQuery.dataUpdatedAt;
  useEffect(() => {
    if (taskId && detailUpdatedAt) void queryClient.invalidateQueries({ queryKey: taskKeys.history(taskId) });
  }, [detailUpdatedAt, queryClient, taskId]);
  const [localMode, setLocalMode] = useState(mode);
  const [editDirty, setEditDirtyState] = useState(false);
  const setEditDirty = useCallback(
    (dirty: boolean) => {
      setEditDirtyState(dirty);
      onDirtyChange?.(dirty);
    },
    [onDirtyChange],
  );
  // Image files in the Files list open in the same image viewer as the images in the details.
  const galleryImages = useMemo(
    () => (task ? taskGalleryImages(task.content, task.attachments) : []),
    [task],
  );
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  useEffect(() => setGalleryIndex(null), [taskId]);
  // Where to go once the user confirms throwing away unsaved edits.
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  useEffect(() => {
    setLocalMode(mode);
  }, [mode, taskId]);

  useEffect(() => {
    if (localMode !== "edit") setEditDirty(false);
  }, [localMode, setEditDirty]);

  // Leaving the edit form (close, cancel, or opening another task) asks first when there are
  // unsaved edits.
  function guard(action: () => void) {
    if (localMode === "edit" && editDirty) setPendingLeave(() => action);
    else action();
  }

  const column = columns.find((item) => item.id === task?.column_id);
  const isSubtask = Boolean(task?.parent);
  const noun = isSubtask ? t("tasks.nounSubtask") : t("tasks.nounTask");

  function openTask(id: string) {
    guard(() => {
      setLocalMode("view");
      onModeChange("view");
      onOpenTask(id);
    });
  }

  function leaveEdit() {
    setLocalMode("view");
    onModeChange("view");
  }

  function switchView(next: string) {
    if (!taskId || !onSwitchView || next === layout) return;
    guard(() => {
      writeTaskViewStyle(next as TaskViewStyle);
      onSwitchView(taskId);
    });
  }

  const viewSwitch = onSwitchView ? (
    <Tooltip label={t("tasks.viewStyleHint")} withinPortal zIndex={400}>
      <SegmentedControl
        size="xs"
        className="shrink-0"
        aria-label={t("tasks.viewStyle")}
        value={layout}
        onChange={switchView}
        data={[
          { value: "modal", label: t("tasks.viewModal") },
          { value: "page", label: t("tasks.viewPage") },
        ]}
      />
    </Tooltip>
  ) : null;

  const content = (
    <>
        {task?.parent ? (
          // shrink-0: inside the flex column this must never be squeezed by the content below.
          <div className="flex shrink-0">
            <Button
              variant="light"
              size="xs"
              leftSection={<BackIcon />}
              onClick={() => openTask(task.parent!.id)}
              className="max-w-full"
              classNames={{ label: "truncate" }}
            >
              {t("tasks.backToParent", { title: task.parent.title })}
            </Button>
          </div>
        ) : null}
        {detailQuery.isLoading ? (
          <Group justify="center" py="xl">
            <Loader />
          </Group>
        ) : null}
        {detailQuery.isError ? (
          <Alert color="red">
            {detailQuery.error instanceof Error ? detailQuery.error.message : t("tasks.failedToLoad")}
          </Alert>
        ) : null}
        {task && localMode === "edit" ? (
          <TaskForm
            key={`${task.id}-edit`}
            initial={task}
            boardId={boardId}
            columnId={task.column_id}
            dueDate={task.due_date}
            submitting={submitting}
            onSubmit={async (payload, files, existingId) => {
              const saved = await onSubmit(payload, files, existingId);
              await detailQuery.refetch();
              return saved;
            }}
            onCancel={() => guard(leaveEdit)}
            onSaved={() => {
              // Saved: back to the details without asking about "unsaved" edits.
              setEditDirty(false);
              leaveEdit();
            }}
            onDirtyChange={setEditDirty}
            onUploadFile={onUploadFile}
            onPatchContent={onPatchContent}
            onDeleteAttachment={onDeleteAttachment}
          />
        ) : null}
        {task && localMode === "view" ? (
          <>
            {/* On wide screens the details and the history scroll separately, side by side. */}
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto lg:flex-row lg:overflow-hidden">
            <div className="min-w-0 pr-1 lg:flex-1 lg:overflow-y-auto">
              <h2 className="mb-4 break-words font-display text-2xl text-[var(--app-text)] sm:text-3xl">
                {task.title}
              </h2>
              <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
                <div className="min-w-0 space-y-4">
                  <DetailSection icon={<DetailsIcon />} title={t("taskForm.details")}>
                    {hasContent(task) ? (
                      // In the modal, long details scroll inside this box. A page has room for them.
                      <div className={layout === "modal" ? "h-[22rem] overflow-y-auto rounded-lg" : "rounded-lg"}>
                        <TaskContentViewer value={task.content} attachments={task.attachments} />
                      </div>
                    ) : (
                      <Text size="sm" c="dimmed">
                        {t("tasks.noContent")}
                      </Text>
                    )}
                  </DetailSection>
                  {isSubtask ? null : (
                    <DetailSection
                      icon={<SubtasksIcon />}
                      title={t("tasks.subtasks")}
                      aside={
                        task.subtasks?.length ? (
                          <span className="text-xs text-[var(--app-text-muted)]">
                            {subtaskProgressLabel(task.subtasks)}
                          </span>
                        ) : null
                      }
                    >
                      <SubtaskList
                        taskId={task.id}
                        query={query}
                        subtasks={task.subtasks ?? []}
                        onOpen={openTask}
                        onDelete={(subtask) =>
                          onDelete(subtask.id, subtask.title, {
                            parentId: task.id,
                          })
                        }
                      />
                    </DetailSection>
                  )}
                </div>

                <div className="min-w-0 space-y-4">
                  <DetailSection icon={<PropertiesIcon />} title={t("tasks.properties")}>
                    <dl className="space-y-3 text-sm">
                      <Property label={t("task.status")}>
                        <span className="inline-flex items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${statusHeaderClass(column?.color ?? "slate")}`}
                            aria-hidden
                          />
                          {column?.name ?? (columnsLoading ? t("common.loading") : t("tasks.unknownStatus"))}
                        </span>
                      </Property>
                      <Property label={t("task.category")}>
                        <CategoryBadge category={task.category} />
                      </Property>
                      <Property label={t("task.priority")}>
                        <PriorityBadge priority={task.priority} />
                      </Property>
                      <Property label={t("task.dates")}>
                        {formatTaskPeriod(task.start_date, task.due_date)}
                      </Property>
                      <Property label={t("tasks.assignees")}>
                        {task.assignees?.length ? (
                          <AssigneeAvatars people={task.assignees} size={26} max={6} />
                        ) : (
                          <span className="text-[var(--app-text-muted)]">{t("filters.unassigned")}</span>
                        )}
                      </Property>
                      <Property label={t("tasks.reminderLabel")}>
                        {task.remind_at ? (
                          formatDateTime(task.remind_at)
                        ) : (
                          <span className="text-[var(--app-text-muted)]">{t("tasks.noReminder")}</span>
                        )}
                      </Property>
                      <Property label={t("tasks.created")}>
                        <span className="text-[var(--app-text-muted)]">{formatDateTime(task.created_at)}</span>
                      </Property>
                      <Property label={t("tasks.updated")}>
                        <span className="text-[var(--app-text-muted)]">{formatDateTime(task.updated_at)}</span>
                      </Property>
                    </dl>
                  </DetailSection>

                  <DetailSection
                    icon={<LinkIcon />}
                    title={t("tasks.linksTitle")}
                    aside={<Count value={task.links.length} />}
                  >
                    {task.links.length ? (
                      <ul className="space-y-1.5 text-sm">
                        {task.links.map((link) => (
                          <li key={link.id} className="truncate">
                            <a
                              href={link.url}
                              target="_blank"
                              rel="noreferrer"
                              title={link.url}
                              className="text-[var(--app-primary)] hover:underline"
                            >
                              {link.label}
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <Text size="sm" c="dimmed">
                        {t("taskForm.noReferenceLinks")}
                      </Text>
                    )}
                  </DetailSection>

                  <DetailSection icon={<FileIcon />} title={t("docs.linkedPages")}>
                    <TaskDocPages taskId={task.id} />
                  </DetailSection>

                  <DetailSection
                    icon={<FileIcon />}
                    title={t("tasks.filesTitle")}
                    aside={<Count value={task.attachments.length} />}
                  >
                    {task.attachments.length ? (
                      <ul className="space-y-1.5 text-sm">
                        {task.attachments.map((attachment) => (
                          <li key={attachment.id} className="truncate">
                            {attachment.download_url && attachment.attachment_kind === "image" ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setGalleryIndex(galleryIndexOf(galleryImages, attachment.download_url))
                                }
                                aria-label={t("tasks.viewImage", { name: attachment.original_name })}
                                className="max-w-full truncate text-left text-[var(--app-primary)] hover:underline"
                              >
                                {attachment.original_name}
                              </button>
                            ) : attachment.download_url ? (
                              <a
                                href={attachment.download_url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[var(--app-primary)] hover:underline"
                              >
                                {attachment.original_name}
                              </a>
                            ) : (
                              attachment.original_name
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <Text size="sm" c="dimmed">
                        {t("tasks.noFiles")}
                      </Text>
                    )}
                  </DetailSection>
                </div>
              </div>
            </div>
            <aside
              aria-label={t("history.title")}
              className="min-w-0 border-t border-[var(--app-border)] pt-4 lg:w-[19rem] lg:shrink-0 lg:overflow-y-auto lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0"
            >
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-[var(--app-text)]">
                <span className="text-[var(--app-primary)]">
                  <HistoryIcon />
                </span>
                {t("history.title")}
              </h3>
              <TaskHistory taskId={task.id} />
            </aside>
            </div>

            <Group className="shrink-0 border-t border-[var(--app-border)] pt-3">
              <Button onClick={() => setLocalMode("edit")}>{t("common.edit")}</Button>
              <Menu>
                <Menu.Target>
                  <Button variant="default">{t("common.more")}</Button>
                </Menu.Target>
                <Menu.Dropdown>
                  {onDuplicate ? (
                    <Menu.Item onClick={() => onDuplicate(task)}>{t("task.duplicate")}</Menu.Item>
                  ) : null}
                  {onMoveToBoard && !isSubtask ? (
                    <Menu.Item onClick={() => onMoveToBoard(task)}>{t("task.moveToBoard")}</Menu.Item>
                  ) : null}
                  <Menu.Item
                    color="red"
                    onClick={() =>
                      onDelete(task.id, task.title, {
                        parentId: task.parent?.id ?? null,
                      })
                    }
                  >
                    {t("common.delete")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Group>
          </>
        ) : null}
    </>
  );

  return (
    <>
      {layout === "page" ? (
        <>
          {pageHeader?.(viewSwitch)}
          <div className="mx-auto flex min-h-0 w-full max-w-[1480px] flex-1 flex-col gap-3 px-4 py-4 sm:px-6 lg:px-8">
            {content}
          </div>
        </>
      ) : (
        <Modal.Root
          opened={taskId !== null}
          onClose={() => guard(onClose)}
          size="auto"
          radius="lg"
          padding="lg"
          returnFocus={false}
          trapFocus={false}
          // Without scaling: the Modal/Page switch measures itself while the modal opens.
          transitionProps={{ transition: "fade", duration: 120 }}
          classNames={{
            // A large, fixed-size frame: the header and action bar stay put and only the middle scrolls.
            // Wider when viewing, to fit the change history next to the details.
            content: `${localMode === "view" ? "w-[min(96vw,90rem)]" : "w-[min(96vw,72rem)]"} !flex flex-col !overflow-hidden`,
            body: "flex min-h-0 flex-1 flex-col gap-3",
          }}
          styles={{ content: { height: `min(${screenHeight(90)}, 60rem)` } }}
        >
          <Modal.Overlay />
          <Modal.Content radius="lg">
            <Modal.Header className="gap-3">
              <Modal.Title className="min-w-0 flex-1">
                {localMode === "edit"
                  ? t("tasks.editTitle", { noun })
                  : isSubtask
                    ? t("tasks.subtaskDetails")
                    : t("tasks.taskDetails")}
              </Modal.Title>
              {/* Not in the title, which names the dialog. */}
              {viewSwitch}
              <Modal.CloseButton className="!ml-0" />
            </Modal.Header>
            <Modal.Body>{content}</Modal.Body>
          </Modal.Content>
        </Modal.Root>
      )}
      <DiscardChangesModal
        opened={pendingLeave !== null}
        onKeepEditing={() => setPendingLeave(null)}
        onDiscard={() => {
          const leave = pendingLeave;
          setPendingLeave(null);
          setEditDirty(false);
          leave?.();
        }}
      />
      <ImageGallery
        images={galleryImages}
        index={galleryIndex}
        onIndexChange={setGalleryIndex}
        onClose={() => setGalleryIndex(null)}
      />
    </>
  );
}

/** True when the rich-text details hold any text, image or list item. */
function hasContent(task: TaskDetail): boolean {
  if (task.content_text?.trim() || task.description?.trim()) return true;
  return JSON.stringify(task.content ?? {}).includes('"type":"image"');
}

/** A framed block with a tinted header, so each part of the task is easy to tell apart. */
function DetailSection({
  icon,
  title,
  aside,
  children,
}: {
  icon: ReactNode;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)]">
      <header className="flex items-center justify-between gap-2 border-b border-[var(--app-border)] bg-[var(--app-surface-muted)] px-3 py-2">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-[var(--app-text)]">
          <span className="shrink-0 text-[var(--app-primary)]">{icon}</span>
          <span className="truncate">{title}</span>
        </h3>
        {aside}
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
      <dt className="text-xs font-medium text-[var(--app-text-muted)]">{label}</dt>
      <dd className="m-0 min-w-0 text-[var(--app-text)]">{children}</dd>
    </div>
  );
}

function Count({ value }: { value: number }) {
  return value ? (
    <span className="rounded-full bg-[var(--app-surface)] px-2 py-0.5 text-xs font-semibold text-[var(--app-text-muted)]">
      {value}
    </span>
  ) : null;
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

function BackIcon() {
  return (
    <Icon>
      <path d="M15 18l-6-6 6-6" />
    </Icon>
  );
}

function DetailsIcon() {
  return (
    <Icon>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M9 12h7M9 16h7M9 8h3" />
    </Icon>
  );
}

function SubtasksIcon() {
  return (
    <Icon>
      <path d="M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M11 6.5h9M11 13.5h9M11 20h9M6 18v2" />
    </Icon>
  );
}

function PropertiesIcon() {
  return (
    <Icon>
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </Icon>
  );
}

function LinkIcon() {
  return (
    <Icon>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </Icon>
  );
}

function HistoryIcon() {
  return (
    <Icon>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5M12 7v5l3 2" />
    </Icon>
  );
}

function FileIcon() {
  return (
    <Icon>
      <path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />
    </Icon>
  );
}
