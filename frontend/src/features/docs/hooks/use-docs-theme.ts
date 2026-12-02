import { useLayoutEffect } from "react";

/**
 * Documents have their own text and button colours. `docs-theme` gives them to an element. Menus and dialogs are
 * outside that element, so they get the colours from this while documents are on the screen.
 */
export function useDocsTheme(): void {
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    dataset.area = "docs";
    return () => {
      delete dataset.area;
    };
  }, []);
}
