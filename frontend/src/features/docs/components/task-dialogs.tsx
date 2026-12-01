import { Button, Group, Loader, Modal, Select, Stack, Text, TextInput } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { boardKeys } from "@/features/board/api/board-queries";
import { useCategories } from "@/features/board/hooks/use-categories";
import { activeColumns, useColumns } from "@/features/board/hooks/use-columns";
import { dashboardKeys } from "@/features/dashboard/hooks/use-dashboard";
import { notificationKeys } from "@/features/notifications/api/notification-queries";
import { useGlobalSearch } from "@/features/search/hooks/use-global-search";
import { descriptionToDoc } from "@/features/tasks/utils/description-to-doc";
import { todayKeys } from "@/features/today/api/today-queries";
import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { DatePickerInput } from "@/lib/date-pickers";
import { todayISO } from "@/lib/dates";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { taskFromText } from "../utils/doc-content";
import { usePageSearch } from "../hooks/use-docs";
import type { PageReference } from "../types";
import { useBoardChoice } from "./doc-dialogs";

/** Finds an existing task, among those the user can open. */
export function TaskPickerModal({
  opened,
  onClose,
  onPick,
}: {
  opened: boolean;
  onClose: () => void;
  onPick: (taskId: string) => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (opened) setText("");
  }, [opened]);
  const { query, groups, isLoading, isError, retry } = useGlobalSearch(text, opened);
  const tasks = groups.find((group) => group.type === "task")?.items ?? [];

  return (
    <Modal opened={opened} onClose={onClose} title={t("docs.linkTask")} radius="lg">
      <Stack gap="sm">
        <TextInput
          type="search"
          label={t("docs.findTask")}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          data-autofocus
        />
        {isLoading ? <Loader size="sm" /> : null}
        {isError ? (
          <Group gap="xs" role="alert">
            <Text size="sm">{t("docs.couldNotSearch")}</Text>
            <Button size="compact-xs" variant="light" onClick={retry}>
              {t("common.retry")}
            </Button>
          </Group>
        ) : null}
        {!isLoading && !isError && query && text.trim() && !tasks.length ? (
          <Text size="sm" c="dimmed">
            {t("docs.noTasksFound")}
          </Text>
        ) : null}
        <ul className="m-0 list-none p-0">
          {tasks.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                className="w-full rounded-md px-2 py-2 text-left hover:bg-[var(--app-surface-muted)]"
                onClick={() => onPick(task.id)}
              >
                <span className="block break-words text-sm font-medium">{task.label}</span>
                <span className="block truncate text-xs text-[var(--app-text-muted)]">
                  {task.board_name}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Stack>
    </Modal>
  );
}

/** Finds a page, among those the user can open. It starts with the latest edited ones. */
export function PagePickerModal({
  opened,
  onClose,
  onPick,
}: {
  opened: boolean;
  onClose: () => void;
  onPick: (page: PageReference) => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (opened) setText("");
  }, [opened]);
  const [query] = useDebouncedValue(text.trim(), 200);
  const search = usePageSearch(query, opened);
  const pages = search.data ?? [];

  return (
    <Modal opened={opened} onClose={onClose} title={t("docEditor.linkPage")} radius="lg">
      <Stack gap="sm">
        <TextInput
          type="search"
          label={t("docEditor.findPage")}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          maxLength={100}
          data-autofocus
        />
        {search.isLoading ? <Loader size="sm" /> : null}
        {search.isError ? (
          <Group gap="xs" role="alert">
            <Text size="sm">{t("docEditor.couldNotSearchPages")}</Text>
            <Button size="compact-xs" variant="light" onClick={() => void search.refetch()}>
              {t("common.retry")}
            </Button>
          </Group>
        ) : null}
        {search.isSuccess && !pages.length ? (
          <Text size="sm" c="dimmed">
            {t("docEditor.noPagesFound")}
          </Text>
        ) : null}
        <ul className="m-0 list-none p-0">
          {pages.map((page) => (
            <li key={page.id}>
              <button
                type="button"
                className="w-full rounded-md px-2 py-2 text-left hover:bg-[var(--app-surface-muted)]"
                onClick={() => onPick(page)}
              >
                <span className="block break-words text-sm font-medium">
                  {page.icon ? `${page.icon} ` : ""}
                  {page.title}
                </span>
                <span className="block truncate text-xs text-[var(--app-text-muted)]">
                  {page.doc_title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Stack>
    </Modal>
  );
}

/** Makes a task from selected text, on a board the user chooses. */
export function TaskFromTextModal({
  text,
  preferredBoardId,
  onClose,
  onCreated,
}: {
  /** The selected text. Null when the dialog is closed. */
  text: string | null;
  preferredBoardId: string | null;
  onClose: () => void;
  onCreated: (taskId: string) => void;
}) {
  const opened = text !== null;
  const queryClient = useQueryClient();
  const { boardId, setBoardId, options, isEmpty } = useBoardChoice(opened, preferredBoardId);
  const columnsQuery = useColumns(opened ? (boardId ?? "") : "", false);
  const categoriesQuery = useCategories(opened ? (boardId ?? "") : "");
  const columns = activeColumns(columnsQuery.data);
  const categories = categoriesQuery.data ?? [];
  const [title, setTitle] = useState("");
  const [chosenColumn, setColumn] = useState<string | null>(null);
  const [chosenCategory, setCategory] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState(todayISO());
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (text === null) return;
    setTitle(taskFromText(text).title);
    setColumn(null);
    setCategory(null);
    setDueDate(todayISO());
  }, [text]);

  // A choice from another board no longer applies, so use the first open status and first category.
  const column =
    columns.find((item) => item.id === chosenColumn) ??
    columns.find((item) => !item.is_done) ??
    columns[0];
  const category = categories.find((item) => item.id === chosenCategory) ?? categories[0];
  const ready = Boolean(title.trim() && boardId && column && category);

  async function create() {
    if (!boardId || !column || !category || text === null || submitting) return;
    const { details } = taskFromText(text);
    setSubmitting(true);
    try {
      const task = await apiClient.createTask({
        column_id: column.id,
        category_id: category.id,
        title: title.trim(),
        due_date: dueDate,
        start_date: dueDate,
        ...(details ? { content: descriptionToDoc(details) } : {}),
      });
      onCreated(task.id);
      notifySuccess(t("boardPage.created", { title: task.title }));
      for (const queryKey of [
        boardKeys.views(boardId),
        boardKeys.list,
        todayKeys.all,
        dashboardKeys.all,
        notificationKeys.all,
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    } catch (error) {
      notifyApiError(error, t("docs.couldNotCreateTask"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={t("docs.taskFromText")}
      radius="lg"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void create();
        }}
      >
        <Stack gap="sm">
          <TextInput
            label={t("task.task")}
            value={title}
            onChange={(event) => setTitle(event.currentTarget.value)}
            maxLength={160}
            required
            data-autofocus
          />
          {text !== null && taskFromText(text).details ? (
            <Text size="xs" c="dimmed">
              {t("docs.taskDetailsHint")}
            </Text>
          ) : null}
          <Select
            label={t("board.board")}
            description={isEmpty ? t("docs.noBoards") : undefined}
            data={options}
            value={boardId}
            onChange={setBoardId}
            allowDeselect={false}
            searchable
          />
          <Select
            label={t("task.status")}
            data={columns.map((item) => ({ value: item.id, label: item.name }))}
            value={column?.id ?? null}
            onChange={setColumn}
            allowDeselect={false}
            disabled={!columns.length}
            description={
              boardId && columnsQuery.isSuccess && !columns.length
                ? t("board.noStatusesTitle")
                : undefined
            }
          />
          <Select
            label={t("task.category")}
            data={categories.map((item) => ({ value: item.id, label: item.name }))}
            value={category?.id ?? null}
            onChange={setCategory}
            allowDeselect={false}
            disabled={!categories.length}
          />
          <DatePickerInput
            label={t("taskForm.dueDate")}
            value={dueDate}
            onChange={(value) => {
              if (typeof value === "string" && value) setDueDate(value);
            }}
            valueFormat="MMM D, YYYY"
          />
          {columnsQuery.isError || categoriesQuery.isError ? (
            <Text size="sm" c="red" role="alert">
              {t("docs.couldNotLoadBoard")}
            </Text>
          ) : null}
          <Group justify="flex-end" mt="xs">
            <Button variant="default" onClick={onClose} disabled={submitting}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" loading={submitting} disabled={!ready}>
              {t("docs.createTask")}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
