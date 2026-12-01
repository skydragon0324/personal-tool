import type * as Docs from "@/features/docs/types";
import { translateServerText } from "@/i18n";

/**
 * Where the FastAPI backend is. Set VITE_API_URL in `.env.local` (see `.env.example`). It is
 * checked and built into the bundle (see `config/app-env.ts`), so run `npm run build` again after changing it. Unset, the backend is
 * taken to be on port 8000 of whatever host served this page, so a plain install works on any server.
 */
export function apiBaseUrl(
  configured: string | undefined = __API_URL__,
  page: { protocol: string; hostname: string } | undefined = typeof window === "undefined" ? undefined : window.location,
): string {
  const explicit = configured?.trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  if (page) return `${page.protocol}//${page.hostname}:8000`;
  return "http://localhost:8000";
}

const API_BASE_URL = apiBaseUrl();

export class ApiError extends Error {
  status: number;
  /** Stable error code from the server (see the backend's error_codes.py), when it sent one. */
  code: string | null;
  params: Record<string, unknown>;

  /** `message` is in the user's language. */
  constructor(message: string, status: number, code: string | null = null, params: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

const CSRF_COOKIE = "life_csrf";
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PUBLIC_MUTATIONS = new Set(["/api/v1/auth/login", "/api/v1/auth/register"]);

let csrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;
let csrfInflight: Promise<string> | null = null;

export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

export function getCsrfToken(): string | null {
  return csrfToken ?? readCsrfCookie();
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

function readCsrfCookie(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${CSRF_COOKIE}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function isAuthApiPath(path: string): boolean {
  return path.startsWith("/api/v1/auth/");
}

async function fetchCsrfToken(): Promise<string> {
  const body = await request<{ csrf_token: string }>("/api/v1/auth/csrf");
  setCsrfToken(body.csrf_token);
  return body.csrf_token;
}

async function ensureCsrfToken(): Promise<string | null> {
  const existing = getCsrfToken();
  if (existing) return existing;
  if (!csrfInflight) {
    csrfInflight = fetchCsrfToken().finally(() => {
      csrfInflight = null;
    });
  }
  try {
    return await csrfInflight;
  } catch {
    return getCsrfToken();
  }
}

function isCsrfFailure(detail: string): boolean {
  return detail.toLowerCase().includes("csrf");
}

interface ErrorBody {
  /** The server's English text (null when it sent something else, e.g. a list of field errors). */
  detail: string | null;
  code: string | null;
  params: Record<string, unknown>;
}

async function readErrorBody(response: Response): Promise<ErrorBody> {
  try {
    const body = (await response.json()) as { detail?: unknown; code?: unknown; params?: unknown };
    return {
      detail: typeof body.detail === "string" ? body.detail : null,
      code: typeof body.code === "string" ? body.code : null,
      params: body.params && typeof body.params === "object" ? (body.params as Record<string, unknown>) : {},
    };
  } catch {
    return { detail: response.statusText || null, code: null, params: {} };
  }
}

/** A full address on the backend, for links and downloads. */
export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await send(path, init);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

/** Sends a request, and throws an `ApiError` if it fails. */
async function send(path: string, init?: RequestInit, retried = false): Promise<Response> {
  const headers = new Headers(init?.headers);
  const isFormData =
    typeof FormData !== "undefined" && init?.body instanceof FormData;

  // Let the browser set multipart boundary for FormData uploads.
  if (!isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const method = (init?.method ?? "GET").toUpperCase();
  if (
    MUTATING.has(method) &&
    !headers.has("X-CSRF-Token") &&
    !PUBLIC_MUTATIONS.has(path)
  ) {
    const token = await ensureCsrfToken();
    if (token) headers.set("X-CSRF-Token", token);
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers,
    cache: "no-store",
    credentials: "include",
  });

  if (!response.ok) {
    if (response.status === 401 && !isAuthApiPath(path)) {
      unauthorizedHandler?.();
    }
    const error = await readErrorBody(response);
    const canRetryCsrf =
      !retried &&
      !isFormData &&
      response.status === 403 &&
      MUTATING.has(method) &&
      !PUBLIC_MUTATIONS.has(path) &&
      isCsrfFailure(error.detail ?? "");
    if (canRetryCsrf) {
      setCsrfToken(null);
      const token = await fetchCsrfToken();
      const retryHeaders = new Headers(headers);
      retryHeaders.set("X-CSRF-Token", token);
      return send(path, { ...init, headers: retryHeaders }, true);
    }
    throw new ApiError(
      translateServerText("serverErrors", error.code, error.params, error.detail),
      response.status,
      error.code,
      error.params,
    );
  }

  return response;
}

export const apiClient = {
  getBoardView: (params: import("@/features/board/types").BoardQueryParams) => {
    const search = new URLSearchParams();
    search.set("date_field", params.dateField);
    search.set("limit", "500");
    if (params.unbounded) {
      search.set("unbounded", "true");
    } else {
      search.set("start_date", params.startDate);
      search.set("end_date", params.endDate);
    }
    return request<import("@/features/board/types").BoardView>(
      `/api/v1/boards/${params.boardId}/view?${search.toString()}`,
    );
  },

  getTask: (taskId: string) =>
    request<import("@/features/board/types").TaskDetail>(`/api/v1/tasks/${taskId}`),

  getTaskHistory: (taskId: string) =>
    request<import("@/features/tasks/types").TaskHistoryEntry[]>(`/api/v1/tasks/${taskId}/history`),

  createTask: (payload: import("@/features/board/types").TaskCreate) =>
    request<import("@/features/board/types").TaskDetail>(`/api/v1/tasks`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateTask: (taskId: string, payload: import("@/features/board/types").TaskUpdate) =>
    request<import("@/features/board/types").TaskDetail>(`/api/v1/tasks/${taskId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  moveTask: (taskId: string, payload: import("@/features/board/types").TaskMove) =>
    request<import("@/features/board/types").TaskDetail>(`/api/v1/tasks/${taskId}/move`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteTask: (taskId: string) =>
    request<void>(`/api/v1/tasks/${taskId}`, {
      method: "DELETE",
    }),

  uploadAttachment: (taskId: string, file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<import("@/features/board/types").TaskAttachment>(
      `/api/v1/tasks/${taskId}/attachments`,
      { method: "POST", body },
    );
  },

  deleteAttachment: (taskId: string, attachmentId: string) =>
    request<void>(`/api/v1/tasks/${taskId}/attachments/${attachmentId}`, {
      method: "DELETE",
    }),

  listCategories: (boardId: string) =>
    request<import("@/features/board/types").CategoryDetail[]>(
      `/api/v1/boards/${boardId}/categories`,
    ),

  createCategory: (
    boardId: string,
    payload: { name: string; color: string },
  ) =>
    request<import("@/features/board/types").CategoryDetail>(
      `/api/v1/boards/${boardId}/categories`,
      { method: "POST", body: JSON.stringify(payload) },
    ),

  health: () => request<{ status: string }>("/api/v1/health"),

  listColumns: (boardId: string, includeArchived = true) =>
    request<import("@/features/board/types").ColumnDetail[]>(
      `/api/v1/boards/${boardId}/columns?include_archived=${includeArchived ? "true" : "false"}`,
    ),

  createColumn: (
    boardId: string,
    payload: { name: string; color?: string; icon_name?: string | null; is_done?: boolean },
  ) =>
    request<import("@/features/board/types").ColumnDetail>(
      `/api/v1/boards/${boardId}/columns`,
      { method: "POST", body: JSON.stringify(payload) },
    ),

  updateColumn: (
    columnId: string,
    payload: { name?: string; color?: string; icon_name?: string | null; is_done?: boolean },
  ) =>
    request<import("@/features/board/types").ColumnDetail>(
      `/api/v1/columns/${columnId}`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),

  reorderColumn: (columnId: string, targetPosition: number) =>
    request<import("@/features/board/types").ColumnDetail>(
      `/api/v1/columns/${columnId}/reorder`,
      { method: "PATCH", body: JSON.stringify({ target_position: targetPosition }) },
    ),

  archiveColumn: (columnId: string, moveToColumnId?: string | null) =>
    request<import("@/features/board/types").ColumnDetail>(
      `/api/v1/columns/${columnId}/archive`,
      {
        method: "POST",
        body: JSON.stringify({ move_to_column_id: moveToColumnId ?? null }),
      },
    ),

  restoreColumn: (columnId: string) =>
    request<import("@/features/board/types").ColumnDetail>(
      `/api/v1/columns/${columnId}/restore`,
      { method: "POST" },
    ),

  deleteColumn: (columnId: string) =>
    request<void>(`/api/v1/columns/${columnId}`, { method: "DELETE" }),

  listBoards: (includeArchived = true) =>
    request<import("@/features/board/types").BoardListItem[]>(
      `/api/v1/boards?include_archived=${includeArchived ? "true" : "false"}`,
    ),

  getBoard: (boardId: string) =>
    request<import("@/features/board/types").BoardListItem>(`/api/v1/boards/${boardId}`),

  createBoard: (payload: import("@/features/board/types").BoardCreate) =>
    request<import("@/features/board/types").BoardListItem>(`/api/v1/boards`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateBoard: (
    boardId: string,
    payload: {
      name?: string;
      color?: string;
      icon_name?: string | null;
      timezone?: string;
      folder_id?: string | null;
    },
  ) =>
    request<import("@/features/board/types").BoardListItem>(`/api/v1/boards/${boardId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  reorderBoard: (boardId: string, targetPosition: number) =>
    request<import("@/features/board/types").BoardListItem>(
      `/api/v1/boards/${boardId}/reorder`,
      { method: "PATCH", body: JSON.stringify({ target_position: targetPosition }) },
    ),

  archiveBoard: (boardId: string) =>
    request<import("@/features/board/types").BoardListItem>(
      `/api/v1/boards/${boardId}/archive`,
      { method: "POST" },
    ),

  restoreBoard: (boardId: string) =>
    request<import("@/features/board/types").BoardListItem>(
      `/api/v1/boards/${boardId}/restore`,
      { method: "POST" },
    ),

  deleteBoard: (boardId: string) =>
    request<void>(`/api/v1/boards/${boardId}`, { method: "DELETE" }),

  listNotes: (params: import("@/features/notepad/types").NoteListParams = {}) => {
    const search = new URLSearchParams();
    if (params.query) search.set("query", params.query);
    if (params.priority) search.set("priority", params.priority);
    if (params.pinned !== undefined) search.set("pinned", String(params.pinned));
    const query = search.toString();
    return request<import("@/features/notepad/types").Note[]>(
      `/api/v1/notes${query ? `?${query}` : ""}`,
    );
  },

  /** Copy a task (content, links, sub-tasks, files) right below the original, unassigned. */
  duplicateTask: (taskId: string) =>
    request<import("@/features/board/types").TaskDetail>(`/api/v1/tasks/${taskId}/duplicate`, { method: "POST" }),

  /** Move a task to another board; the assignee stays only if they are on that board. */
  moveTaskToBoard: (taskId: string, payload: { board_id: string; column_id?: string | null }) =>
    request<import("@/features/board/types").TaskDetail>(`/api/v1/tasks/${taskId}/move-to-board`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listBoardFolders: () => request<import("@/features/board/types").BoardFolder[]>(`/api/v1/board-folders`),

  createBoardFolder: (name: string) =>
    request<import("@/features/board/types").BoardFolder>(`/api/v1/board-folders`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  renameBoardFolder: (folderId: string, name: string) =>
    request<import("@/features/board/types").BoardFolder>(`/api/v1/board-folders/${folderId}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),

  deleteBoardFolder: (folderId: string) =>
    request<void>(`/api/v1/board-folders/${folderId}`, { method: "DELETE" }),

  getDashboardTasks: (params: { state?: "open" | "done" | "all"; boardId?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.state) search.set("state", params.state);
    if (params.boardId) search.set("board_id", params.boardId);
    const query = search.toString();
    return request<import("@/features/dashboard/types").DashboardTaskList>(
      `/api/v1/dashboard/tasks${query ? `?${query}` : ""}`,
    );
  },

  /** Tasks due in the visible calendar range (inclusive), across every board you can open. */
  getCalendarTasks: (
    params: { startDate: string; endDate: string; boardId?: string | null; limit?: number },
    signal?: AbortSignal,
  ) => {
    const search = new URLSearchParams();
    search.set("start_date", params.startDate);
    search.set("end_date", params.endDate);
    if (params.boardId) search.set("board_id", params.boardId);
    if (params.limit) search.set("limit", String(params.limit));
    return request<import("@/features/calendar/types").CalendarTaskList>(
      `/api/v1/calendar/tasks?${search.toString()}`,
      { signal },
    );
  },

  /** Tasks, boards, notes and plans whose names or text contain `query`. */
  search: (
    params: { query: string; type?: import("@/features/search/types").SearchType; limit?: number },
    signal?: AbortSignal,
  ) => {
    const search = new URLSearchParams();
    search.set("q", params.query);
    if (params.type) search.set("type", params.type);
    if (params.limit) search.set("limit", String(params.limit));
    return request<import("@/features/search/types").SearchResponse>(`/api/v1/search?${search.toString()}`, {
      signal,
    });
  },

  getPlansOverview: (today: string) =>
    request<import("@/features/plans/types").PlanOverview>(
      `/api/v1/plans/overview?today=${encodeURIComponent(today)}`,
    ),

  getDashboardSummary: (today: string) =>
    request<import("@/features/dashboard/types").DashboardSummary>(
      `/api/v1/dashboard/summary?today=${encodeURIComponent(today)}`,
    ),

  listSchedule: (weekStart: string, today: string) =>
    request<import("@/features/schedule/types").ScheduleWeek>(
      `/api/v1/schedule?week_start=${encodeURIComponent(weekStart)}&today=${encodeURIComponent(today)}`,
    ),

  setScheduleOccurrence: (
    entryId: string,
    occurrenceDate: string,
    payload: { is_completed: boolean },
  ) =>
    request<{
      schedule_entry_id: string;
      occurrence_date: string;
      is_completed: boolean;
      completed_at: string | null;
    }>(`/api/v1/schedule/${entryId}/occurrences/${occurrenceDate}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  getToday: (date: string) =>
    request<import("@/features/today/types").TodayResponse>(
      `/api/v1/today?date=${encodeURIComponent(date)}`,
    ),

  createSchedule: (payload: import("@/features/schedule/types").ScheduleEntryCreate) =>
    request<import("@/features/schedule/types").ScheduleEntry>(`/api/v1/schedule`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateSchedule: (
    entryId: string,
    payload: import("@/features/schedule/types").ScheduleEntryUpdate,
  ) =>
    request<import("@/features/schedule/types").ScheduleEntry>(`/api/v1/schedule/${entryId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteSchedule: (entryId: string) =>
    request<void>(`/api/v1/schedule/${entryId}`, { method: "DELETE" }),

  getNote: (noteId: string) =>
    request<import("@/features/notepad/types").Note>(`/api/v1/notes/${noteId}`),

  createNote: (payload: import("@/features/notepad/types").NoteCreate) =>
    request<import("@/features/notepad/types").Note>(`/api/v1/notes`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateNote: (noteId: string, payload: import("@/features/notepad/types").NoteUpdate) =>
    request<import("@/features/notepad/types").Note>(`/api/v1/notes/${noteId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteNote: (noteId: string) =>
    request<void>(`/api/v1/notes/${noteId}`, { method: "DELETE" }),

  createSubtask: (taskId: string, payload: { title: string }) =>
    request<import("@/features/board/types").TaskSubtask>(
      `/api/v1/tasks/${taskId}/subtasks`,
      { method: "POST", body: JSON.stringify(payload) },
    ),

  updateSubtask: (
    taskId: string,
    subtaskId: string,
    payload: { title?: string; is_completed?: boolean },
  ) =>
    request<import("@/features/board/types").TaskSubtask>(
      `/api/v1/tasks/${taskId}/subtasks/${subtaskId}`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),

  deleteSubtask: (taskId: string, subtaskId: string) =>
    request<void>(`/api/v1/tasks/${taskId}/subtasks/${subtaskId}`, {
      method: "DELETE",
    }),

  reorderSubtasks: (
    taskId: string,
    payload: {
      subtask_id: string;
      before_subtask_id?: string | null;
      after_subtask_id?: string | null;
    },
  ) =>
    request<import("@/features/board/types").TaskSubtask[]>(
      `/api/v1/tasks/${taskId}/subtasks/reorder`,
      { method: "PATCH", body: JSON.stringify(payload) },
    ),

  me: () => request<import("@/features/auth/types").AuthUser>("/api/v1/auth/me"),

  getCsrf: () => fetchCsrfToken(),

  register: (payload: import("@/features/auth/types").RegisterPayload) =>
    request<import("@/features/auth/types").AuthResponse>("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }).then((body) => {
      setCsrfToken(body.csrf_token);
      return body;
    }),

  login: (payload: import("@/features/auth/types").LoginPayload) =>
    request<import("@/features/auth/types").AuthResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }).then((body) => {
      setCsrfToken(body.csrf_token);
      return body;
    }),

  updateProfile: (payload: import("@/features/auth/types").ProfileUpdatePayload) =>
    request<import("@/features/auth/types").AuthUser>("/api/v1/auth/me", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  changePassword: (payload: import("@/features/auth/types").PasswordChangePayload) =>
    request<void>("/api/v1/auth/password", { method: "POST", body: JSON.stringify(payload) }),

  logout: () =>
    request<void>("/api/v1/auth/logout", { method: "POST" }).finally(() => {
      setCsrfToken(null);
    }),

  getNotifications: () =>
    request<import("@/features/notifications/types").NotificationFeed>("/api/v1/notifications"),

  markNotificationRead: (notificationId: string) =>
    request<import("@/features/notifications/types").AppNotification>(
      `/api/v1/notifications/${notificationId}/read`,
      { method: "POST" },
    ),

  markAllNotificationsRead: () =>
    request<void>("/api/v1/notifications/read-all", { method: "POST" }),

  dismissNotification: (notificationId: string) =>
    request<void>(`/api/v1/notifications/${notificationId}`, { method: "DELETE" }),

  /** Remind me about the notification's task at `remindAt` (ISO with offset); hides the notice. */
  snoozeNotification: (notificationId: string, remindAt: string) =>
    request<void>(`/api/v1/notifications/${notificationId}/snooze`, {
      method: "POST",
      body: JSON.stringify({ remind_at: remindAt }),
    }),

  /** Move the notification's task to its board's completed status. */
  completeNotificationTask: (notificationId: string) =>
    request<void>(`/api/v1/notifications/${notificationId}/complete-task`, { method: "POST" }),

  dismissAllNotifications: () => request<void>("/api/v1/notifications", { method: "DELETE" }),

  getNotificationPreferences: () =>
    request<import("@/features/notifications/types").NotificationPreferences>(
      "/api/v1/notifications/preferences",
    ),

  updateNotificationPreferences: (
    payload: import("@/features/notifications/types").NotificationPreferencesUpdate,
  ) =>
    request<import("@/features/notifications/types").NotificationPreferences>(
      "/api/v1/notifications/preferences",
      { method: "PATCH", body: JSON.stringify(payload) },
    ),

  /** Without `boardId`, the documents of every board. */
  listDocs: (show: Docs.DocFilter, query: string, boardId: string | null = null) => {
    const search = new URLSearchParams({ show });
    if (query) search.set("query", query);
    if (boardId) search.set("board_id", boardId);
    return request<Docs.DocSummary[]>(`/api/v1/docs?${search.toString()}`);
  },

  getDoc: (docId: string) => request<Docs.DocDetail>(`/api/v1/docs/${docId}`),

  /** Sending the same `request_id` again returns the document that was created the first time. */
  createDoc: (payload: {
    board_id: string;
    title: string;
    first_page_title: string;
    request_id?: string;
  }) =>
    request<Docs.DocDetail>("/api/v1/docs", { method: "POST", body: JSON.stringify(payload) }),

  updateDocSettings: (docId: string, payload: { is_wiki?: boolean; is_protected?: boolean }) =>
    request<Docs.DocDetail>(`/api/v1/docs/${docId}/settings`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  /** Gives every page of the document this font and text size. */
  applyDocTypography: (
    docId: string,
    payload: { font: Docs.PageFont; size: Docs.PageTextSize },
  ) =>
    request<Docs.DocDetail>(`/api/v1/docs/${docId}/typography`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /** Makes a template of the whole document or, with `page_id`, of a page and its subpages. */
  createDocTemplate: (
    docId: string,
    payload: { title: string; board_id: string; page_id?: string },
  ) =>
    request<Docs.DocDetail>(`/api/v1/docs/${docId}/templates`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  createDocFromTemplate: (
    templateId: string,
    payload: { title: string; board_id: string; request_id?: string },
  ) =>
    request<Docs.DocDetail>(`/api/v1/doc-templates/${templateId}/docs`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  addPagesFromTemplate: (
    docId: string,
    payload: { template_id: string; parent_page_id: string | null },
  ) =>
    request<Docs.DocPage>(`/api/v1/docs/${docId}/pages/from-template`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /** The text of the exported file. */
  exportDoc: async (
    source: { docId: string } | { pageId: string },
    format: "html" | "markdown",
  ): Promise<string> => {
    const path = "docId" in source ? `docs/${source.docId}` : `doc-pages/${source.pageId}`;
    const response = await send(`/api/v1/${path}/export?format=${format}`);
    return response.text();
  },

  updateDoc: (docId: string, payload: { title: string }) =>
    request<Docs.DocDetail>(`/api/v1/docs/${docId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  duplicateDoc: (docId: string, boardId: string) =>
    request<Docs.DocDetail>(`/api/v1/docs/${docId}/duplicate`, {
      method: "POST",
      body: JSON.stringify({ board_id: boardId }),
    }),

  archiveDoc: (docId: string) =>
    request<Docs.DocDetail>(`/api/v1/docs/${docId}/archive`, { method: "POST" }),

  restoreDoc: (docId: string) =>
    request<Docs.DocDetail>(`/api/v1/docs/${docId}/restore`, { method: "POST" }),

  setDocFavorite: (docId: string, favorite: boolean) =>
    request<void>(`/api/v1/docs/${docId}/favorite`, { method: favorite ? "PUT" : "DELETE" }),

  getDocPeople: (docId: string) => request<Docs.DocPeople>(`/api/v1/docs/${docId}/people`),

  updateDocSharing: (docId: string, boardRole: Docs.ShareRole) =>
    request<Docs.DocPeople>(`/api/v1/docs/${docId}/sharing`, {
      method: "PATCH",
      body: JSON.stringify({ board_role: boardRole }),
    }),

  shareDoc: (docId: string, loginId: string, role: Docs.ShareRole) =>
    request<Docs.DocPeople>(`/api/v1/docs/${docId}/shares`, {
      method: "PUT",
      body: JSON.stringify({ login_id: loginId, role }),
    }),

  removeDocShare: (docId: string, userId: string) =>
    request<Docs.DocPeople>(`/api/v1/docs/${docId}/shares/${userId}`, { method: "DELETE" }),

  uploadDocImage: (docId: string, file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<Docs.DocAttachment>(`/api/v1/docs/${docId}/attachments`, {
      method: "POST",
      body,
    });
  },

  uploadDocFile: (docId: string, file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<Docs.DocAttachment>(`/api/v1/docs/${docId}/files`, { method: "POST", body });
  },

  createDocPage: (
    docId: string,
    payload: {
      title: string;
      parent_page_id: string | null;
      content?: Docs.DocPage["content"];
    },
  ) =>
    request<Docs.DocPage>(`/api/v1/docs/${docId}/pages`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getDocPage: (pageId: string) => request<Docs.DocPage>(`/api/v1/doc-pages/${pageId}`),

  updateDocPage: (pageId: string, payload: Docs.DocPageUpdate) =>
    request<Docs.DocPage>(`/api/v1/doc-pages/${pageId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteDocPage: (pageId: string, children: "move" | "delete") =>
    request<Docs.DocDetail>(`/api/v1/doc-pages/${pageId}?children=${children}`, {
      method: "DELETE",
    }),

  moveDocPage: (pageId: string, payload: { parent_page_id: string | null; position: number }) =>
    request<Docs.DocDetail>(`/api/v1/doc-pages/${pageId}/move`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  moveDocPageToDoc: (
    pageId: string,
    payload: { doc_id: string; parent_page_id: string | null },
  ) =>
    request<Docs.DocDetail>(`/api/v1/doc-pages/${pageId}/move-to-doc`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /** Null removes the icon or cover. Anything left out stays the same. */
  updateDocPageSettings: (
    pageId: string,
    payload: { icon?: string | null; cover?: string | null; style?: Docs.PageStyle },
  ) =>
    request<Docs.DocPage>(`/api/v1/doc-pages/${pageId}/settings`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  setDocPageProtected: (pageId: string, isProtected: boolean) =>
    request<Docs.DocPage>(`/api/v1/doc-pages/${pageId}/protection`, {
      method: "PUT",
      body: JSON.stringify({ is_protected: isProtected }),
    }),

  createSyncedBlock: (pageId: string, content: NonNullable<Docs.DocPage["content"]>) =>
    request<Docs.DocPage>(`/api/v1/doc-pages/${pageId}/synced-blocks`, {
      method: "POST",
      body: JSON.stringify({ content }),
    }),

  listDocPageTasks: (pageId: string) =>
    request<Docs.PageTask[]>(`/api/v1/doc-pages/${pageId}/tasks`),

  setDocPageTask: (pageId: string, taskId: string, linked: boolean) =>
    request<void>(`/api/v1/doc-pages/${pageId}/tasks/${taskId}`, {
      method: linked ? "PUT" : "DELETE",
    }),

  duplicateDocPage: (pageId: string) =>
    request<Docs.DocPage>(`/api/v1/doc-pages/${pageId}/duplicate`, { method: "POST" }),

  listDocRevisions: (pageId: string) =>
    request<Docs.DocRevisionSummary[]>(`/api/v1/doc-pages/${pageId}/revisions`),

  getDocRevision: (pageId: string, revisionId: string) =>
    request<Docs.DocRevision>(`/api/v1/doc-pages/${pageId}/revisions/${revisionId}`),

  restoreDocRevision: (pageId: string, revisionId: string, expectedVersion: number) =>
    request<Docs.DocPage>(`/api/v1/doc-pages/${pageId}/revisions/${revisionId}/restore`, {
      method: "POST",
      body: JSON.stringify({ expected_version: expectedVersion }),
    }),

  /** Keeps edits that could not be saved in the page's history. */
  keepDocConflictCopy: (pageId: string, payload: Pick<Docs.DocPage, "title" | "content">) =>
    request<Docs.DocRevision>(`/api/v1/doc-pages/${pageId}/conflict-copies`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listDocComments: (pageId: string) =>
    request<Docs.DocComment[]>(`/api/v1/doc-pages/${pageId}/comments`),

  createDocComment: (
    pageId: string,
    payload: {
      body: string;
      parent_comment_id: string | null;
      mention_user_ids: string[];
      /** Only for the first comment of a thread. */
      anchor?: { start: string; end: string; text: string };
      assignee_user_id?: string;
    },
  ) =>
    request<Docs.DocComment>(`/api/v1/doc-pages/${pageId}/comments`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateDocComment: (
    commentId: string,
    payload: { resolved?: boolean; assignee_user_id?: string | null },
  ) =>
    request<Docs.DocComment>(`/api/v1/doc-comments/${commentId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  getTaskReferences: (taskIds: string[]) =>
    request<Docs.TaskReference[]>(
      `/api/v1/task-references?${new URLSearchParams(taskIds.map((id) => ["ids", id])).toString()}`,
    ),

  getPageReferences: (pageIds: string[]) =>
    request<Docs.PageReference[]>(
      `/api/v1/page-references?${new URLSearchParams(pageIds.map((id) => ["ids", id])).toString()}`,
    ),

  searchDocPages: (query: string) =>
    request<Docs.PageReference[]>(
      `/api/v1/page-search?${new URLSearchParams({ query }).toString()}`,
    ),

  listTaskDocPages: (taskId: string) =>
    request<Docs.TaskDocPage[]>(`/api/v1/tasks/${taskId}/doc-pages`),

  listPlans: () => request<import("@/features/plans/types").PlanSummary[]>("/api/v1/plans"),

  getPlan: (planId: string) => request<import("@/features/plans/types").PlanDetail>(`/api/v1/plans/${planId}`),

  createPlan: (payload: import("@/features/plans/types").PlanCreate) =>
    request<import("@/features/plans/types").PlanDetail>("/api/v1/plans", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updatePlan: (planId: string, payload: import("@/features/plans/types").PlanUpdate) =>
    request<import("@/features/plans/types").PlanDetail>(`/api/v1/plans/${planId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deletePlan: (planId: string) => request<void>(`/api/v1/plans/${planId}`, { method: "DELETE" }),

  createPlanDay: (planId: string, payload: import("@/features/plans/types").PlanDayCreate) =>
    request<import("@/features/plans/types").PlanDay>(`/api/v1/plans/${planId}/days`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updatePlanDay: (dayId: string, payload: import("@/features/plans/types").PlanDayUpdate) =>
    request<import("@/features/plans/types").PlanDay>(`/api/v1/plan-days/${dayId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deletePlanDay: (dayId: string) => request<void>(`/api/v1/plan-days/${dayId}`, { method: "DELETE" }),

  createPlanItem: (dayId: string, payload: { title: string }) =>
    request<import("@/features/plans/types").PlanItem>(`/api/v1/plan-days/${dayId}/items`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updatePlanItem: (itemId: string, payload: import("@/features/plans/types").PlanItemUpdate) =>
    request<import("@/features/plans/types").PlanItem>(`/api/v1/plan-items/${itemId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deletePlanItem: (itemId: string) =>
    request<void>(`/api/v1/plan-items/${itemId}`, { method: "DELETE" }),

  getBoardMembers: (boardId: string) =>
    request<import("@/features/board/types").BoardMembers>(`/api/v1/boards/${boardId}/members`),

  inviteBoardMember: (boardId: string, loginId: string) =>
    request<import("@/features/board/types").BoardInviteResult>(`/api/v1/boards/${boardId}/members`, {
      method: "POST",
      body: JSON.stringify({ login_id: loginId }),
    }),

  /** Delete a status; tasks in an active status move to `moveToColumnId` first. */
  deleteColumnMovingTasks: (columnId: string, moveToColumnId: string | null) =>
    request<void>(
      `/api/v1/columns/${columnId}${moveToColumnId ? `?move_to_column_id=${moveToColumnId}` : ""}`,
      { method: "DELETE" },
    ),

  /** Owner removes a member, or pass your own id to leave the board. */
  removeBoardMember: (boardId: string, userId: string) =>
    request<void>(`/api/v1/boards/${boardId}/members/${userId}`, { method: "DELETE" }),

};
