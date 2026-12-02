import { t } from "@/i18n";

/**
 * Icons for sections and headings. The same list is in the backend (`doc_content.py`), which
 * refuses any other. `globals.css` draws them, so they are never part of the text.
 */
export const BLOCK_ICONS = [
  "info",
  "tip",
  "warning",
  "success",
  "target",
  "checklist",
  "flag",
  "calendar",
  "people",
  "star",
] as const;
export type BlockIcon = (typeof BLOCK_ICONS)[number];

export function safeIcon(value: unknown): BlockIcon | null {
  return BLOCK_ICONS.find((icon) => icon === value) ?? null;
}

export function iconName(icon: BlockIcon): string {
  switch (icon) {
    case "info":
      return t("docEditor.iconInfo");
    case "tip":
      return t("docEditor.iconTip");
    case "warning":
      return t("docEditor.iconWarning");
    case "success":
      return t("docEditor.iconSuccess");
    case "target":
      return t("docEditor.iconTarget");
    case "checklist":
      return t("docEditor.iconChecklist");
    case "flag":
      return t("docEditor.iconFlag");
    case "calendar":
      return t("docEditor.iconCalendar");
    case "people":
      return t("docEditor.iconPeople");
    case "star":
      return t("docEditor.iconStar");
  }
}
