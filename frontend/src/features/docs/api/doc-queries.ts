import type { DocFilter } from "../types";

export const docKeys = {
  all: ["docs"] as const,
  lists: ["docs", "list"] as const,
  /** `boardId` is null for every board, so one board's documents are never used for another. */
  list: (boardId: string | null, show: DocFilter, query: string) =>
    ["docs", "list", boardId, show, query] as const,
  details: ["docs", "detail"] as const,
  detail: (docId: string) => ["docs", "detail", docId] as const,
  people: (docId: string) => ["docs", "people", docId] as const,
  pages: ["docs", "page"] as const,
  page: (pageId: string) => ["docs", "page", pageId] as const,
  comments: (pageId: string) => ["docs", "comments", pageId] as const,
  revisions: (pageId: string) => ["docs", "revisions", pageId] as const,
  revision: (pageId: string, revisionId: string) =>
    ["docs", "revisions", pageId, revisionId] as const,
  /** The tasks related to a page. */
  pageTasks: (pageId: string) => ["docs", "page-tasks", pageId] as const,
  /** The pages related to a task. */
  taskPages: ["docs", "task-pages"] as const,
  forTask: (taskId: string) => ["docs", "task-pages", taskId] as const,
  taskReferences: (ids: readonly string[]) => ["docs", "task-references", ...ids] as const,
  allPageReferences: ["docs", "page-references"] as const,
  pageReferences: (ids: readonly string[]) => ["docs", "page-references", ...ids] as const,
  pageSearch: (query: string) => ["docs", "page-search", query] as const,
};
