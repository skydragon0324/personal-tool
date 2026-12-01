import { createContext, useContext } from "react";

import { DOCS_BASE } from "../utils/page-tree";

/** Where documents open: on the main Documents page, or in a board's Documents tab. */
export const DocsBaseContext = createContext(DOCS_BASE);

/** For `docHref` and `pageHref`, so links stay on the board the user is looking at. */
export function useDocsBase(): string {
  return useContext(DocsBaseContext);
}
