import { createContext, useContext } from "react";

/** What the blocks in a page need to know about it. */
export interface DocContextValue {
  docId: string;
  /** The page, also inside one of its synced blocks. */
  pageId: string;
  boardId: string | null;
  insideSyncedBlock: boolean;
  /** An earlier version, where synced blocks must not be changed either. */
  readOnly: boolean;
}

export const DocContext = createContext<DocContextValue>({
  docId: "",
  pageId: "",
  boardId: null,
  insideSyncedBlock: false,
  readOnly: false,
});

export function useDocContext(): DocContextValue {
  return useContext(DocContext);
}
