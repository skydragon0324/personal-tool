import type { DocPageSummary } from "../types";

export interface PageNode {
  page: DocPageSummary;
  depth: number;
  children: PageNode[];
}

/** The pages with the same parent, in order. */
export function childPages(
  pages: readonly DocPageSummary[],
  parentId: string | null,
): DocPageSummary[] {
  return pages
    .filter((page) => page.parent_page_id === parentId)
    .sort((a, b) => a.position - b.position);
}

export function buildPageTree(pages: readonly DocPageSummary[]): PageNode[] {
  const build = (parentId: string | null, depth: number): PageNode[] =>
    childPages(pages, parentId).map((page) => ({
      page,
      depth,
      children: build(page.id, depth + 1),
    }));
  return build(null, 0);
}

/** Every page in reading order: each page is followed by its subpages. */
export function flattenPages(pages: readonly DocPageSummary[]): PageNode[] {
  const walk = (nodes: PageNode[]): PageNode[] =>
    nodes.flatMap((node) => [node, ...walk(node.children)]);
  return walk(buildPageTree(pages));
}

/** The page and everything below it. */
export function subtreeIds(pages: readonly DocPageSummary[], pageId: string): Set<string> {
  const found = new Set([pageId]);
  // A Set also visits items added while looping.
  for (const id of found) {
    for (const page of pages) if (page.parent_page_id === id) found.add(page.id);
  }
  return found;
}

/** The pages above this one, from its parent up. */
export function ancestorIds(pages: readonly DocPageSummary[], pageId: string): string[] {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const found: string[] = [];
  let parentId = byId.get(pageId)?.parent_page_id ?? null;
  while (parentId && !found.includes(parentId)) {
    found.push(parentId);
    parentId = byId.get(parentId)?.parent_page_id ?? null;
  }
  return found;
}

/** The main Documents page. Its addresses also work for people who are not on a document's board. */
export const DOCS_BASE = "/docs";

/** A board's Documents tab. Its documents open below this address. */
export function boardDocsHref(boardId: string): string {
  return `/boards/${boardId}/documents`;
}

/** Shows the whole list instead of opening the first document. */
export function docListHref(base: string): string {
  return `${base}?view=list`;
}

/** With `base`, the document opens there instead. See `useDocsBase`. */
export function docHref(docId: string, base = DOCS_BASE): string {
  return `${base}/${docId}`;
}

export function pageHref(docId: string, pageId: string, base = DOCS_BASE): string {
  return `${base}/${docId}/pages/${pageId}`;
}
