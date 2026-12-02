import type { TiptapJSON } from "@/features/board/types";

const UUID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const ID = new RegExp(`^${UUID}$`);
const IMAGE_SRC = new RegExp(`^(?:https?://[^/]+)?/api/v1/doc-attachments/${UUID}/download$`);
const LINK_SCHEMES = new Set(["http", "https", "mailto", "tel"]);
const WORDS_PER_MINUTE = 200;
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
const WORD = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}'’_-])+`, "gu");

// These match the server's checks (doc_content.py), so the editor never makes content that the
// server would refuse to save.

export function isId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

/** Only images uploaded to a document, never ones from other sites. */
export function isAllowedImage(src: unknown): src is string {
  return typeof src === "string" && IMAGE_SRC.test(src);
}

export function isAllowedLink(href: unknown): href is string {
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

/** A link from what someone typed. Null if it cannot be used. "example.com" gets an https://. */
export function linkFromInput(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(value)) return `mailto:${value}`;
  // "localhost:3000" has a port, not a scheme.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value) || /^tel:/i.test(value);
  const href = hasScheme || /^[/#?]/.test(value) ? value : `https://${value}`;
  return isAllowedLink(href) ? href : null;
}

interface AnyNode {
  type?: unknown;
  attrs?: Record<string, unknown> | null;
  content?: unknown;
}

/** The ids of the tasks or pages that a page refers to. */
export function referencedIds(
  content: TiptapJSON | null,
  type: "taskReference" | "pageReference",
): string[] {
  const attribute = type === "taskReference" ? "taskId" : "pageId";
  const found = new Set<string>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const node = value as AnyNode;
    const id = node.attrs?.[attribute];
    if (node.type === type && isId(id)) found.add(id);
    if (Array.isArray(node.content)) node.content.forEach(visit);
  };
  visit(content);
  return [...found];
}

/** Every word. Chinese and Japanese have no spaces, so each of their characters counts. */
export function countWords(text: string): number {
  return (text.match(WORD) ?? []).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

export function readingMinutes(words: number): number {
  return words ? Math.max(1, Math.round(words / WORDS_PER_MINUTE)) : 0;
}

/** A title made from selected text: its first line, and the rest if it doesn't all fit. */
export function taskFromText(text: string): { title: string; details: string } {
  const trimmed = text.trim();
  const firstLine = trimmed.split("\n", 1)[0].trim().replace(/\s+/g, " ");
  const title = firstLine.slice(0, 160).trim();
  return { title, details: title === trimmed ? "" : trimmed };
}
