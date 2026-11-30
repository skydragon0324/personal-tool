import type { TiptapJSON } from "@/features/board/types";

const UUID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const TASK_ID = new RegExp(`^${UUID}$`);
const IMAGE_SRC = new RegExp(`^(?:https?://[^/]+)?/api/v1/doc-attachments/${UUID}/download$`);
const LINK_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

// These match the server's checks (doc_content.py), so the editor never makes content that the
// server would refuse to save.

export function isTaskId(value: unknown): value is string {
  return typeof value === "string" && TASK_ID.test(value);
}

/** Only images uploaded to a document, never ones from other sites. */
export function isAllowedImage(src: unknown): boolean {
  return typeof src === "string" && IMAGE_SRC.test(src);
}

export function isAllowedLink(href: unknown): boolean {
  if (typeof href !== "string") return false;
  // Browsers ignore spaces and control characters inside a scheme.
  // eslint-disable-next-line no-control-regex
  const cleaned = href.replace(/[\u0000- \u007f]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned)?.[1];
  if (scheme && !LINK_SCHEMES.has(scheme.toLowerCase())) return false;
  // The server cannot read an address with unmatched brackets in its host.
  const host = /^(?:[a-z][a-z0-9+.-]*:)?\/\/([^/?#]*)/i.exec(cleaned)?.[1] ?? "";
  return !/[[\]]/.test(host);
}

/** The ids of the tasks referenced in a page. */
export function referencedTaskIds(content: TiptapJSON | null): string[] {
  const found = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const { type, attrs, content: children } = node as {
      type?: unknown;
      attrs?: { taskId?: unknown } | null;
      content?: unknown;
    };
    if (type === "taskReference" && isTaskId(attrs?.taskId)) found.add(attrs.taskId);
    if (Array.isArray(children)) children.forEach(visit);
  };
  visit(content);
  return [...found];
}

/** A title for a task made from selected text: its first line, and the rest if it doesn't all fit. */
export function taskFromText(text: string): { title: string; details: string } {
  const trimmed = text.trim();
  const firstLine = trimmed.split("\n", 1)[0].trim().replace(/\s+/g, " ");
  const title = firstLine.slice(0, 160).trim();
  return { title, details: title === trimmed ? "" : trimmed };
}
