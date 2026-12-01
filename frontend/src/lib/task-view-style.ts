/** How tasks open: in a modal over the current screen, or as a full page with its own address. */
export type TaskViewStyle = "modal" | "page";

/** The `life-management:` prefix means logging out clears it, like the other view choices. */
export const TASK_VIEW_STYLE_KEY = "life-management:task-view-style";

export function readTaskViewStyle(): TaskViewStyle {
  try {
    return window.localStorage.getItem(TASK_VIEW_STYLE_KEY) === "page" ? "page" : "modal";
  } catch {
    return "modal";
  }
}

export function writeTaskViewStyle(style: TaskViewStyle): void {
  try {
    window.localStorage.setItem(TASK_VIEW_STYLE_KEY, style);
  } catch {
    // Storage is blocked, so the choice only applies to the task that is open.
  }
}

/** A task's own page. The address has no board, so it still works after the task is moved. */
export function taskPageHref(taskId: string, mode: "view" | "edit" = "view"): string {
  return `/tasks/${encodeURIComponent(taskId)}${mode === "edit" ? "?edit=1" : ""}`;
}

/** A task in a modal over its board. */
export function taskModalHref(boardId: string, taskId: string): string {
  return `/boards/${boardId}?task=${encodeURIComponent(taskId)}`;
}

/** Where a task opens, in the style the user chose. */
export function taskHref(boardId: string, taskId: string): string {
  return readTaskViewStyle() === "page" ? taskPageHref(taskId) : taskModalHref(boardId, taskId);
}
