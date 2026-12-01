import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { ApiError, apiClient } from "@/lib/api-client";

import { docKeys } from "../api/doc-queries";
import type { DocDetail, DocFilter, DocPage, DocPeople, ShareRole } from "../types";

/** How often an open document checks for other people's changes. */
const REFRESH_MS = 10_000;
const LIST_REFRESH_MS = 30_000;
/** The most ids the server accepts in one request. */
const REFERENCE_BATCH = 100;

export function useDocs(
  show: DocFilter,
  query: string,
  {
    boardId = null,
    enabled = true,
    keepUpdated = false,
  }: {
    boardId?: string | null;
    enabled?: boolean;
    /** Check for other people's new and renamed documents, for a list that stays open. */
    keepUpdated?: boolean;
  } = {},
) {
  return useQuery({
    enabled,
    queryKey: docKeys.list(boardId, show, query),
    queryFn: () => apiClient.listDocs(show, query, boardId),
    staleTime: 0,
    refetchInterval: (list) =>
      keepUpdated && !isGone(list.state.error) ? LIST_REFRESH_MS : false,
    refetchOnWindowFocus: keepUpdated,
  });
}

export function useDoc(docId: string | null) {
  return useQuery({
    queryKey: docKeys.detail(docId ?? ""),
    queryFn: () => apiClient.getDoc(docId ?? ""),
    enabled: docId !== null,
    staleTime: 0,
    // Stop checking once the document is gone or can no longer be opened.
    refetchInterval: (query) => (isGone(query.state.error) ? false : REFRESH_MS),
    refetchOnWindowFocus: true,
  });
}

/** A page and its settings. Its text comes from its live session. */
export function useDocPage(pageId: string | null) {
  return useQuery({
    queryKey: docKeys.page(pageId ?? ""),
    queryFn: () => apiClient.getDocPage(pageId ?? ""),
    enabled: pageId !== null,
    staleTime: 0,
    refetchInterval: (query) => (isGone(query.state.error) ? false : REFRESH_MS),
    refetchOnWindowFocus: true,
  });
}

export function useDocPeople(docId: string, enabled = true) {
  return useQuery({
    queryKey: docKeys.people(docId),
    queryFn: () => apiClient.getDocPeople(docId),
    enabled,
    staleTime: 0,
  });
}

export function useDocComments(pageId: string) {
  return useQuery({
    queryKey: docKeys.comments(pageId),
    queryFn: () => apiClient.listDocComments(pageId),
    staleTime: 0,
    refetchInterval: REFRESH_MS,
  });
}

export function useDocRevisions(pageId: string, enabled: boolean) {
  return useQuery({
    queryKey: docKeys.revisions(pageId),
    queryFn: () => apiClient.listDocRevisions(pageId),
    enabled,
    staleTime: 0,
  });
}

export function useDocRevision(pageId: string, revisionId: string | null) {
  return useQuery({
    queryKey: docKeys.revision(pageId, revisionId ?? ""),
    queryFn: () => apiClient.getDocRevision(pageId, revisionId ?? ""),
    enabled: revisionId !== null,
    // Autosave can still be adding to the newest one.
    staleTime: 0,
  });
}

/** Loads things by id, and keeps them up to date. Ones the user cannot open are left out. */
function useReferences<T extends { id: string }>(
  wantedIds: string[],
  queryKey: (ids: string[]) => readonly unknown[],
  load: (ids: string[]) => Promise<T[]>,
) {
  const key = [...new Set(wantedIds)].sort().join(",");
  const ids = useMemo(() => (key ? key.split(",") : []), [key]);
  return useQuery({
    queryKey: queryKey(ids),
    queryFn: async () => {
      const batches: string[][] = [];
      for (let start = 0; start < ids.length; start += REFERENCE_BATCH) {
        batches.push(ids.slice(start, start + REFERENCE_BATCH));
      }
      const results = await Promise.all(batches.map(load));
      return new Map(results.flat().map((item) => [item.id, item]));
    },
    enabled: ids.length > 0,
    staleTime: 0,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    // Adding one to the page must not make the others flicker.
    placeholderData: (previous) => previous,
  });
}

/** The current title and status of tasks. */
export function useTaskReferences(taskIds: string[]) {
  return useReferences(taskIds, docKeys.taskReferences, apiClient.getTaskReferences);
}

/** The current title and document of pages. */
export function usePageReferences(pageIds: string[]) {
  return useReferences(pageIds, docKeys.pageReferences, apiClient.getPageReferences);
}

/** Pages by page or document title, or the latest edited ones. */
export function usePageSearch(query: string, enabled: boolean) {
  return useQuery({
    queryKey: docKeys.pageSearch(query),
    queryFn: () => apiClient.searchDocPages(query),
    enabled,
    staleTime: 0,
    placeholderData: (previous) => previous,
  });
}

/** The tasks related to a page, mentioned in its text or linked by hand. */
export function usePageTasks(pageId: string) {
  return useQuery({
    queryKey: docKeys.pageTasks(pageId),
    queryFn: () => apiClient.listDocPageTasks(pageId),
    staleTime: 0,
    refetchInterval: REFRESH_MS,
  });
}

/** Links a page and a task by hand, or removes that link. */
export function useLinkPageTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ pageId, taskId, linked }: { pageId: string; taskId: string; linked: boolean }) =>
      apiClient.setDocPageTask(pageId, taskId, linked),
    onSettled: (_result, _error, { pageId, taskId }) => {
      void queryClient.invalidateQueries({ queryKey: docKeys.pageTasks(pageId) });
      return queryClient.invalidateQueries({ queryKey: docKeys.forTask(taskId) });
    },
  });
}

export function useTaskDocPages(taskId: string) {
  return useQuery({
    queryKey: docKeys.forTask(taskId),
    queryFn: () => apiClient.listTaskDocPages(taskId),
    staleTime: 0,
  });
}

/** True when the thing does not exist or the user can no longer open it. */
export function isGone(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 403);
}

export function useDocMutations() {
  const queryClient = useQueryClient();

  function store(doc: DocDetail) {
    queryClient.setQueryData(docKeys.detail(doc.id), doc);
    void queryClient.invalidateQueries({ queryKey: docKeys.lists });
    // Task details show document and page names, and leave out archived documents.
    void queryClient.invalidateQueries({ queryKey: docKeys.taskPages });
  }

  function storePeople(docId: string, people: DocPeople) {
    queryClient.setQueryData(docKeys.people(docId), people);
  }

  function storePage(page: DocPage) {
    queryClient.setQueryData(docKeys.page(page.id), page);
    return refresh(page.doc_id);
  }

  function refresh(docId: string) {
    void queryClient.invalidateQueries({ queryKey: docKeys.lists });
    return queryClient.invalidateQueries({ queryKey: docKeys.detail(docId) });
  }

  // It may have been created even so, if only the reply was lost.
  const refreshLists = () => void queryClient.invalidateQueries({ queryKey: docKeys.lists });
  const create = useMutation({
    mutationFn: apiClient.createDoc,
    onSuccess: store,
    onError: refreshLists,
  });
  const rename = useMutation({
    mutationFn: ({ docId, title }: { docId: string; title: string }) =>
      apiClient.updateDoc(docId, { title }),
    onSuccess: store,
  });
  const duplicate = useMutation({
    mutationFn: ({ docId, boardId }: { docId: string; boardId: string }) =>
      apiClient.duplicateDoc(docId, boardId),
    onSuccess: store,
  });
  const setArchived = useMutation({
    mutationFn: ({ docId, archived }: { docId: string; archived: boolean }) =>
      archived ? apiClient.archiveDoc(docId) : apiClient.restoreDoc(docId),
    onSuccess: store,
  });
  const updateSettings = useMutation({
    mutationFn: ({
      docId,
      ...settings
    }: {
      docId: string;
      is_wiki?: boolean;
      is_protected?: boolean;
    }) => apiClient.updateDocSettings(docId, settings),
    onSuccess: (doc) => {
      store(doc);
      return queryClient.invalidateQueries({ queryKey: docKeys.pages });
    },
  });
  const applyTypography = useMutation({
    mutationFn: ({
      docId,
      ...typography
    }: { docId: string } & Parameters<typeof apiClient.applyDocTypography>[1]) =>
      apiClient.applyDocTypography(docId, typography),
    onSuccess: (doc) => {
      store(doc);
      return queryClient.invalidateQueries({ queryKey: docKeys.pages });
    },
  });
  const saveTemplate = useMutation({
    mutationFn: ({
      docId,
      ...template
    }: { docId: string } & Parameters<typeof apiClient.createDocTemplate>[1]) =>
      apiClient.createDocTemplate(docId, template),
    onSuccess: store,
  });
  const createFromTemplate = useMutation({
    mutationFn: ({
      templateId,
      ...doc
    }: { templateId: string } & Parameters<typeof apiClient.createDocFromTemplate>[1]) =>
      apiClient.createDocFromTemplate(templateId, doc),
    onSuccess: store,
    onError: refreshLists,
  });
  const setFavorite = useMutation({
    mutationFn: ({ docId, favorite }: { docId: string; favorite: boolean }) =>
      apiClient.setDocFavorite(docId, favorite),
    onSuccess: (_result, { docId }) => refresh(docId),
  });

  const setBoardRole = useMutation({
    mutationFn: ({ docId, role }: { docId: string; role: ShareRole }) =>
      apiClient.updateDocSharing(docId, role),
    onSuccess: (people, { docId }) => storePeople(docId, people),
  });
  const share = useMutation({
    mutationFn: ({ docId, loginId, role }: { docId: string; loginId: string; role: ShareRole }) =>
      apiClient.shareDoc(docId, loginId, role),
    onSuccess: (people, { docId }) => storePeople(docId, people),
  });
  const removeShare = useMutation({
    mutationFn: ({ docId, userId }: { docId: string; userId: string }) =>
      apiClient.removeDocShare(docId, userId),
    onSuccess: (people, { docId }) => storePeople(docId, people),
  });

  const addPage = useMutation({
    mutationFn: ({
      docId,
      title,
      parentId,
      content,
    }: {
      docId: string;
      title: string;
      parentId: string | null;
      content?: DocPage["content"];
    }) => apiClient.createDocPage(docId, { title, parent_page_id: parentId, content }),
    // Wait for the new tree, so the new page is in it when it opens.
    onSuccess: (page) => refresh(page.doc_id),
  });
  const duplicatePage = useMutation({
    mutationFn: apiClient.duplicateDocPage,
    onSuccess: (page) => refresh(page.doc_id),
  });
  const movePage = useMutation({
    mutationFn: ({
      pageId,
      parentId,
      position,
    }: {
      pageId: string;
      parentId: string | null;
      position: number;
    }) => apiClient.moveDocPage(pageId, { parent_page_id: parentId, position }),
    onSuccess: store,
  });
  const addFromTemplate = useMutation({
    mutationFn: ({
      docId,
      templateId,
      parentId,
    }: {
      docId: string;
      templateId: string;
      parentId: string | null;
    }) =>
      apiClient.addPagesFromTemplate(docId, {
        template_id: templateId,
        parent_page_id: parentId,
      }),
    onSuccess: (page) => refresh(page.doc_id),
  });
  const movePageToDoc = useMutation({
    mutationFn: ({
      pageId,
      docId,
      parentId,
    }: {
      pageId: string;
      docId: string;
      parentId: string | null;
    }) => apiClient.moveDocPageToDoc(pageId, { doc_id: docId, parent_page_id: parentId }),
    onSuccess: async (doc) => {
      store(doc);
      // Also the document it came from, and links that show the page's document.
      await queryClient.invalidateQueries({ queryKey: docKeys.pages });
      void queryClient.invalidateQueries({ queryKey: docKeys.details });
      void queryClient.invalidateQueries({ queryKey: docKeys.allPageReferences });
    },
  });
  const updatePageSettings = useMutation({
    mutationFn: ({
      pageId,
      ...settings
    }: { pageId: string } & Parameters<typeof apiClient.updateDocPageSettings>[1]) =>
      apiClient.updateDocPageSettings(pageId, settings),
    onSuccess: storePage,
  });
  const setPageProtected = useMutation({
    mutationFn: ({ pageId, isProtected }: { pageId: string; isProtected: boolean }) =>
      apiClient.setDocPageProtected(pageId, isProtected),
    onSuccess: storePage,
  });
  const deletePage = useMutation({
    mutationFn: ({ pageId, children }: { pageId: string; children: "move" | "delete" }) =>
      apiClient.deleteDocPage(pageId, children),
    onSuccess: store,
  });

  return {
    create,
    rename,
    duplicate,
    setArchived,
    setFavorite,
    setBoardRole,
    share,
    removeShare,
    addPage,
    duplicatePage,
    movePage,
    movePageToDoc,
    addFromTemplate,
    updatePageSettings,
    setPageProtected,
    deletePage,
    updateSettings,
    applyTypography,
    saveTemplate,
    createFromTemplate,
    refresh,
  };
}

/** Call after a page was saved without its live session. */
export function useStoreSavedPage() {
  const queryClient = useQueryClient();
  return useCallback(
    (page: DocPage) => {
      queryClient.setQueryData(docKeys.page(page.id), page);
      for (const queryKey of [
        docKeys.lists,
        docKeys.detail(page.doc_id),
        docKeys.revisions(page.id),
        docKeys.taskPages,
        docKeys.allPageReferences,
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    [queryClient],
  );
}
