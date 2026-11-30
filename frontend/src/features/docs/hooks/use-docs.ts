import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { ApiError, apiClient } from "@/lib/api-client";

import { docKeys } from "../api/doc-queries";
import type { DocDetail, DocFilter, DocPage, DocPeople, ShareRole } from "../types";

/** How often an open document checks for other people's changes. */
const REFRESH_MS = 10_000;
/** The most task ids the server accepts in one request. */
const REFERENCE_BATCH = 100;

export function useDocs(show: DocFilter, query: string) {
  return useQuery({
    queryKey: docKeys.list(show, query),
    queryFn: () => apiClient.listDocs(show, query),
    staleTime: 0,
  });
}

export function useDoc(docId: string) {
  return useQuery({
    queryKey: docKeys.detail(docId),
    queryFn: () => apiClient.getDoc(docId),
    staleTime: 0,
    // Stop checking once the document is gone or can no longer be opened.
    refetchInterval: (query) => (isGone(query.state.error) ? false : REFRESH_MS),
    refetchOnWindowFocus: true,
  });
}

/** A page's saved content. It is never kept after closing, so a page always opens up to date. */
export function useDocPage(pageId: string) {
  return useQuery({
    queryKey: docKeys.page(pageId),
    queryFn: () => apiClient.getDocPage(pageId),
    staleTime: 0,
    gcTime: 0,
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

/** The current title and status of tasks. Ones the user cannot open are missing from `data`. */
export function useTaskReferences(taskIds: string[]) {
  const key = [...new Set(taskIds)].sort().join(",");
  const ids = useMemo(() => (key ? key.split(",") : []), [key]);
  return useQuery({
    queryKey: docKeys.taskReferences(ids),
    queryFn: async () => {
      const batches: string[][] = [];
      for (let start = 0; start < ids.length; start += REFERENCE_BATCH) {
        batches.push(ids.slice(start, start + REFERENCE_BATCH));
      }
      const results = await Promise.all(
        batches.map((batch) => apiClient.getTaskReferences(batch)),
      );
      return new Map(results.flat().map((task) => [task.id, task]));
    },
    enabled: ids.length > 0,
    staleTime: 0,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    // Adding a task to the page must not make the others flicker.
    placeholderData: (previous) => previous,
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

  function refresh(docId: string) {
    void queryClient.invalidateQueries({ queryKey: docKeys.lists });
    return queryClient.invalidateQueries({ queryKey: docKeys.detail(docId) });
  }

  const create = useMutation({ mutationFn: apiClient.createDoc, onSuccess: store });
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
    }: {
      docId: string;
      title: string;
      parentId: string | null;
    }) => apiClient.createDocPage(docId, { title, parent_page_id: parentId }),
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
    deletePage,
    refresh,
  };
}

/** Updates what is shown elsewhere after a page is saved. */
export function useStoreSavedPage() {
  const queryClient = useQueryClient();
  return useMemo(
    () => (page: DocPage) => {
      queryClient.setQueryData<DocDetail>(docKeys.detail(page.doc_id), (doc) =>
        doc && {
          ...doc,
          pages: doc.pages.map((item) =>
            // A slower, older reply must not undo a newer one.
            item.id === page.id && item.version < page.version
              ? { ...item, title: page.title, version: page.version }
              : item,
          ),
        },
      );
      void queryClient.invalidateQueries({ queryKey: docKeys.lists });
      void queryClient.invalidateQueries({ queryKey: docKeys.revisions(page.id) });
      void queryClient.invalidateQueries({ queryKey: docKeys.taskPages });
    },
    [queryClient],
  );
}
