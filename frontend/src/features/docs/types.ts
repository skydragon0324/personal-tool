import type { TiptapJSON } from "@/features/board/types";

export type ShareRole = "view" | "comment" | "edit";
/** "manage" is the board owner, or the document's creator while they are on the board. */
export type DocRole = ShareRole | "manage";
export type DocFilter = "active" | "favorites" | "archived";

export interface DocSummary {
  id: string;
  title: string;
  /** Null when you can open the document but not its board. */
  board_id: string | null;
  board_name: string | null;
  role: DocRole;
  is_favorite: boolean;
  page_count: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  /** The page that matched a search. Null if only the document's title matched. */
  match: { page_id: string; title: string; snippet: string | null } | null;
}

export interface DocPageSummary {
  id: string;
  parent_page_id: string | null;
  position: number;
  title: string;
  /** Goes up whenever the title or content is saved. */
  version: number;
}

export interface DocDetail extends DocSummary {
  pages: DocPageSummary[];
}

export interface DocPage extends DocPageSummary {
  doc_id: string;
  content: TiptapJSON | null;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocPageUpdate {
  expected_version: number;
  title?: string;
  content?: TiptapJSON | null;
  /** Keep the previous version in the history, even if you saved it moments ago. */
  new_revision?: boolean;
}

export interface DocRevisionSummary {
  id: string;
  version: number;
  /** "conflict": edits that could not be saved, kept in the history instead. */
  kind: "created" | "edit" | "restore" | "conflict";
  title: string;
  user_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocRevision extends DocRevisionSummary {
  content: TiptapJSON | null;
}

export interface DocPerson {
  user_id: string;
  display_name: string;
  login_id: string;
  role: DocRole;
  on_board: boolean;
  /** They have their own access instead of the board's. */
  has_share: boolean;
}

export interface DocPeople {
  board_role: ShareRole;
  people: DocPerson[];
}

export interface DocCommentPerson {
  id: string;
  display_name: string;
}

export interface DocComment {
  id: string;
  page_id: string;
  /** The first comment of the thread. Null for that first comment itself. */
  parent_comment_id: string | null;
  author: DocCommentPerson | null;
  body: string;
  mentions: DocCommentPerson[];
  resolved_at: string | null;
  resolved_by_name: string | null;
  created_at: string;
}

export interface DocAttachment {
  id: string;
  original_name: string;
  download_url: string;
}

/** A task's current title and status. */
export interface TaskReference {
  id: string;
  title: string;
  board_id: string;
  status_name: string;
  status_color: string;
  is_done: boolean;
}

/** A page that references a task. */
export interface TaskDocPage {
  page_id: string;
  page_title: string;
  doc_id: string;
  doc_title: string;
}

export function canComment(role: DocRole): boolean {
  return role !== "view";
}

export function canEdit(role: DocRole): boolean {
  return role === "edit" || role === "manage";
}
