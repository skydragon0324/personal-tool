import { MantineProvider } from "@mantine/core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";

import { applyDetailToView, tasksByColumnFromView } from "../api/board-queries";
import type { BoardColumn, BoardFilters, BoardView, TaskDetail, TaskSummary } from "../types";
import { filterTasksByColumn } from "../utils/filter-tasks";
import { TaskPageView } from "./task-page-view";
import { TaskTable } from "./task-table";

const ANN = { id: "ann", display_name: "Ann", login_id: "ann" };
const PEOPLE = [
  { user_id: "ann", display_name: "Ann", login_id: "ann", role: "owner" as const },
  { user_id: "bob", display_name: "Bob", login_id: "bob", role: "member" as const },
];

function task(id: string, columnId: string, position: number, patch: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id,
    column_id: columnId,
    title: `Task ${id}`,
    start_date: "2026-11-01",
    due_date: "2026-11-02",
    priority: "medium",
    position,
    version: 1,
    completed_at: null,
    created_at: "",
    updated_at: "",
    content_preview: "",
    checklist_completed: 0,
    checklist_total: 0,
    link_count: 0,
    attachment_count: 0,
    subtask_total: 0,
    subtask_completed: 0,
    category: { id: "c", name: "C", color: "gray" },
    assignees: [],
    ...patch,
  };
}

function column(id: string, isDone: boolean, tasks: TaskSummary[]): BoardColumn {
  return { id, name: `Status ${id}`, color: "blue", icon_name: null, position: 0, is_done: isDone, archived_at: null, tasks };
}

const COLUMNS = [
  column("todo", false, [
    task("2", "todo", 1, { priority: "high" }),
    task("1", "todo", 0, { priority: "high", content_preview: "A short description", assignees: [ANN] }),
    task("low", "todo", 2, { priority: "low" }),
  ]),
  column("done", true, [task("3", "done", 0, { priority: "high" })]),
];
const VIEW = { columns: COLUMNS } as BoardView;
const FILTERS: BoardFilters = { priorities: ["high"], query: "", categoryIds: [], assigneeIds: [] };
const VISIBLE = filterTasksByColumn(tasksByColumnFromView(VIEW), FILTERS);

function renderPage(tasksByColumn = VISIBLE) {
  const props = { onOpenDetail: jest.fn(), onMoveStatus: jest.fn(), onAssign: jest.fn() };
  render(
    createElement(
      MantineProvider,
      { env: "test" },
      createElement(TaskPageView, { columns: COLUMNS, tasksByColumn, people: PEOPLE, ...props }),
    ),
  );
  return props;
}

const titles = () => screen.getAllByRole("button", { name: /^Task \w+$/ }).map((item) => item.textContent);

describe("task page view", () => {
  it("shows the filtered tasks in board order, with descriptions", () => {
    renderPage();
    expect(titles()).toEqual(["Task 1", "Task 2", "Task 3"]);
    expect(screen.getByText("A short description")).toBeInTheDocument();
  });

  it("shows the same tasks as the table", () => {
    const { unmount } = render(
      createElement(
        MantineProvider,
        { env: "test" },
        createElement(TaskTable, {
          columns: COLUMNS,
          tasksByColumn: VISIBLE,
          onOpenDetail: jest.fn(),
          onMoveStatus: jest.fn(),
        }),
      ),
    );
    const inTable = titles();
    unmount();
    renderPage();
    expect([...titles()].sort()).toEqual([...inTable].sort());
  });

  it("opens the task's details from its title", async () => {
    const { onOpenDetail } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Task 1" }));
    expect(onOpenDetail).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "view");
  });

  it("changes a task's status and assignees", async () => {
    const { onMoveStatus, onAssign } = renderPage();
    await userEvent.click(screen.getByRole("textbox", { name: "Status of Task 1" }));
    await userEvent.click(await screen.findByRole("option", { name: "Status done" }));
    expect(onMoveStatus).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "done");

    await userEvent.click(screen.getByRole("button", { name: "Assignees of Task 1: Ann" }));
    const menu = await screen.findByRole("menu");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Bob" }));
    expect(onAssign).toHaveBeenLastCalledWith(expect.objectContaining({ id: "1" }), ["ann", "bob"]);
    expect(screen.getByRole("button", { name: "Assignees of Task 2: Unassigned" })).toBeInTheDocument();
  });

  it("says when no tasks match", () => {
    renderPage({});
    expect(screen.getByText("No tasks match the current filters.")).toBeInTheDocument();
  });
});

it("keeps a task's assignees when it is changed, so assignee filters still match", () => {
  const detail = {
    ...task("1", "done", 0, { priority: "high", assignees: [ANN] }),
    content_text: null,
    description: null,
    links: [],
    attachments: [],
    subtasks: [],
  } as unknown as TaskDetail;
  const updated = tasksByColumnFromView(
    applyDetailToView({ ...VIEW, summary: { total: 0, completed: 0, remaining: 0 } }, detail),
  );
  const filtered = filterTasksByColumn(updated, { ...FILTERS, assigneeIds: ["ann"] });
  expect(filtered.done.map((item) => item.id)).toEqual(["1"]);
});
