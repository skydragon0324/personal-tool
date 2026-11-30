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

export function docHref(docId: string): string {
  return `/docs/${docId}`;
}

export function pageHref(docId: string, pageId: string): string {
  return `/docs/${docId}/pages/${pageId}`;
}
