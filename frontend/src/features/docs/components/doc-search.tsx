import { ActionIcon, Menu, TextInput } from "@mantine/core";

import { SearchIcon, SlidersIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";

import type { DocFilter } from "../types";
import { ToggleItem } from "./toggle-item";

export function DocSearch({
  value,
  onChange,
  size,
}: {
  value: string;
  onChange: (value: string) => void;
  size: "xs" | "sm";
}) {
  return (
    <TextInput
      type="search"
      size={size}
      className="min-w-0 flex-1"
      aria-label={t("docs.search")}
      placeholder={t("docs.searchDocs")}
      title={t("docs.search")}
      leftSection={<SearchIcon />}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      maxLength={100}
    />
  );
}

/** Which documents to show. */
export function DocFilterMenu({
  show,
  onShow,
  size = "md",
}: {
  show: DocFilter;
  onShow: (show: DocFilter) => void;
  size?: "md" | "lg";
}) {
  const labels: Record<DocFilter, string> = {
    active: t("docs.showAll"),
    favorites: t("docs.showFavorites"),
    wikis: t("docs.showWikis"),
    templates: t("docs.showTemplates"),
    archived: t("docs.showArchived"),
  };
  const label = t("docs.showing", { filter: labels[show] });
  return (
    <Menu shadow="md" position="bottom-end" withinPortal returnFocus>
      <Menu.Target>
        <ActionIcon
          variant={show === "active" ? "default" : "light"}
          size={size}
          aria-label={label}
          title={label}
        >
          <SlidersIcon />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{t("docs.show")}</Menu.Label>
        {(Object.keys(labels) as DocFilter[]).map((filter) => (
          <ToggleItem key={filter} active={filter === show} onClick={() => onShow(filter)}>
            {labels[filter]}
          </ToggleItem>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
