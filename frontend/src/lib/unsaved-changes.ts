import { t } from "@/i18n";

/**
 * Whether a form on the current page has unsaved edits. It is not React state, so leaving right
 * after saving or discarding never sees an old value.
 */
let unsaved = false;

export function setUnsavedChanges(value: boolean): void {
  unsaved = value;
}

export function hasUnsavedChanges(): boolean {
  return unsaved;
}

/** For actions that would lose the edits without leaving the page. False if the user keeps them. */
export function confirmDiscardChanges(): boolean {
  if (unsaved && !window.confirm(`${t("common.discardTitle")} ${t("common.discardBody")}`)) {
    return false;
  }
  unsaved = false;
  return true;
}
