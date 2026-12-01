import type { TiptapJSON } from "@/features/board/types";

export type ShareRole = "view" | "comment" | "edit";
/** "manage" is the board owner, or the document's creator while they are on the board. */
export type DocRole = ShareRole | "manage";
export type DocFilter = "active" | "favorites" | "wikis" | "templates" | "archived";
export type TemplateKind = "doc" | "page";

export interface DocSummary {
  id: string;
  title: string;
  /** Null when you can open the document but not its board. */
  board_id: string | null;
  board_name: string | null;
  /** Who created it. Null if their account was deleted. */
  owner_name: string | null;
  role: DocRole;
  is_favorite: boolean;
  is_wiki: boolean;
  /** Nobody can edit it, but people can still comment. */
  is_protected: boolean;
  /** Only set for templates. */
  template_kind: TemplateKind | null;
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
  icon: string | null;
  is_protected: boolean;
  /** Goes up whenever the title or content is saved. */
  version: number;
}

export interface DocDetail extends DocSummary {
  pages: DocPageSummary[];
}

export type PageFont = "sans" | "serif" | "mono";
export type PageTextSize = "small" | "normal" | "large";
export type PageWidth = "default" | "full";

/** Anything missing is the default: sans, normal and default width. */
export interface PageStyle {
  font?: PageFont | null;
  size?: PageTextSize | null;
  width?: PageWidth | null;
}

export interface DocPerson {
  id: string;
  display_name: string;
}

export interface DocPage extends DocPageSummary {
  doc_id: string;
  /** "synced" is what a synced block shows. It is not in the page tree. */
  kind: "page" | "synced";
  /** For a synced block, the page it was made on. Null if that page was deleted. */
  home_page_id: string | null;
  subtitle: string;
  /** A colour name, or "attachment:" and the id of an image in the document. */
  cover: string | null;
  style: PageStyle;
  /** Your role on the document. */
  role: DocRole;
  /** False if you cannot change the page now, for example because it is protected. */
  can_edit: boolean;
  author_name: string | null;
  /** Everyone who has edited the page, latest first. */
  contributors: DocPerson[];
  content: TiptapJSON | null;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocPageUpdate {
  expected_version: number;
  title?: string;
  content?: TiptapJSON | null;
  /** The editor version that made `content` (`FORMAT_VERSION`). */
  format_version?: number;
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
  /** Everyone whose edits are in this version. */
  contributor_names: string[];
  created_at: string;
  updated_at: string;
}

export interface DocRevision extends DocRevisionSummary {
  content: TiptapJSON | null;
}

export interface DocAccess {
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
  people: DocAccess[];
}

export interface DocComment {
  id: string;
  page_id: string;
  /** The first comment of the thread. Null for that first comment itself. */
  parent_comment_id: string | null;
  author: DocPerson | null;
  body: string;
  /** The passage the thread is about, if any. See `findAnchor`. */
  anchor_start: string | null;
  anchor_end: string | null;
  anchor_text: string | null;
  assignee: DocPerson | null;
  mentions: DocPerson[];
  resolved_at: string | null;
  resolved_by_name: string | null;
  created_at: string;
}

export interface DocAttachment {
  id: string;
  original_name: string;
  content_type: string;
  size_bytes: number;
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

/** A task related to a page. */
export interface PageTask extends TaskReference {
  /** It is in the page's text. */
  mentioned: boolean;
  /** Someone linked it to the page by hand. */
  linked: boolean;
}

/** A page's current title and document. */
export interface PageReference {
  id: string;
  title: string;
  icon: string | null;
  doc_id: string;
  doc_title: string;
}

/** A page related to a task. */
export interface TaskDocPage {
  page_id: string;
  page_title: string;
  doc_id: string;
  doc_title: string;
  /** Someone linked them by hand. Otherwise, the task is only in the page's text. */
  linked: boolean;
}

export function canComment(role: DocRole): boolean {
  return role !== "view";
}

export function canEdit(role: DocRole): boolean {
  return role === "edit" || role === "manage";
}
