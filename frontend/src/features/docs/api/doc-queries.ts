import type { DocFilter } from "../types";

export const docKeys = {
  all: ["docs"] as const,
  lists: ["docs", "list"] as const,
  list: (show: DocFilter, query: string) => ["docs", "list", show, query] as const,
  detail: (docId: string) => ["docs", "detail", docId] as const,
  people: (docId: string) => ["docs", "people", docId] as const,
  page: (pageId: string) => ["docs", "page", pageId] as const,
  comments: (pageId: string) => ["docs", "comments", pageId] as const,
  revisions: (pageId: string) => ["docs", "revisions", pageId] as const,
  revision: (pageId: string, revisionId: string) =>
    ["docs", "revisions", pageId, revisionId] as const,
  /** The pages that reference a task. */
  taskPages: ["docs", "task-pages"] as const,
  forTask: (taskId: string) => ["docs", "task-pages", taskId] as const,
  taskReferences: (ids: readonly string[]) => ["docs", "task-references", ...ids] as const,
};
