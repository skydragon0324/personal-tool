import { Button, Group, Popover, Textarea } from "@mantine/core";
import { useRef, useState } from "react";

import { colorName, t } from "@/i18n";
import { apiClient, apiUrl } from "@/lib/api-client";
import { notifyApiError } from "@/lib/notify";

import { ACCENTS, COLOR_NAMES, type ColorName } from "../editor/colors";
import { useDocMutations } from "../hooks/use-docs";
import { useSharedText } from "../hooks/use-live-session";
import type { DocPage } from "../types";
import type { LiveSession } from "../utils/live-session";

const ICONS = [
  ..."📄📝📌📚📖🗂📋📊📈📅🎯🚀💡⭐🔥✅❗❓⚠🔧🔒🔑🧭🗺🏠🏢👥💬📣🎉🎨🧪🐞💻📱📦💰🌍🌱☕",
];

/** The style of a cover that is a colour. Null for anything unknown. */
function coverColor(cover: string): string | null {
  const name = COLOR_NAMES.find((item) => item === cover);
  return name ? `linear-gradient(120deg, ${ACCENTS[name]}, ${ACCENTS[name]}55)` : null;
}

/**
 * The page's cover, icon and title, and who wrote it. Subtitles can no longer be added, but a page
 * that already has one keeps it, and it can still be changed or removed.
 */
export function PageHead({
  page,
  session,
  editable,
}: {
  page: DocPage;
  session: LiveSession;
  editable: boolean;
}) {
  const [title, setTitle] = useSharedText(session, "title");
  const [subtitle, setSubtitle] = useSharedText(session, "subtitle");
  // Clearing the subtitle must not remove the box while someone is typing in it.
  const [inSubtitle, setInSubtitle] = useState(false);
  const titleBefore = useRef(title);
  const coverImage = page.cover?.startsWith("attachment:")
    ? apiUrl(`/api/v1/doc-attachments/${page.cover.slice("attachment:".length)}/download`)
    : null;
  const color = page.cover && !coverImage ? coverColor(page.cover) : null;
  // Only the people still listed besides the author.
  const others = page.contributors.filter((person) => person.display_name !== page.author_name);

  return (
    <header className="doc-head">
      {coverImage ? <img src={coverImage} alt="" className="doc-cover" /> : null}
      {color ? <div className="doc-cover" style={{ background: color }} aria-hidden /> : null}
      <div className="doc-head-text">
        {page.icon ? (
          <span className="doc-icon" aria-hidden>
            {page.icon}
          </span>
        ) : null}
        {editable ? <LookButtons page={page} /> : null}
        {editable ? (
          <>
            <Textarea
              variant="unstyled"
              aria-label={t("docs.pageTitle")}
              placeholder={t("docs.pageTitle")}
              value={title}
              maxLength={160}
              autosize
              minRows={1}
              onFocus={() => {
                if (title.trim()) titleBefore.current = title;
              }}
              // A title is one line, even when it is too long to fit on one.
              onChange={(event) => setTitle(event.currentTarget.value.replace(/\n/g, " "))}
              onBlur={() => {
                // A page always needs a title, so go back to the last one.
                if (!title.trim()) setTitle(titleBefore.current || t("docs.untitledPage"));
              }}
              classNames={{ input: "doc-title" }}
            />
            {subtitle || inSubtitle ? (
              <Textarea
                variant="unstyled"
                aria-label={t("docs.subtitle")}
                placeholder={t("docs.subtitle")}
                value={subtitle}
                maxLength={300}
                autosize
                minRows={1}
                onFocus={() => setInSubtitle(true)}
                onBlur={() => setInSubtitle(false)}
                onChange={(event) => setSubtitle(event.currentTarget.value.replace(/\n/g, " "))}
                classNames={{ input: "doc-subtitle" }}
              />
            ) : null}
          </>
        ) : (
          <>
            <h2 className="doc-title">{title}</h2>
            {subtitle ? <p className="doc-subtitle">{subtitle}</p> : null}
          </>
        )}
        <p className="m-0 mt-2 text-sm text-[var(--app-text-muted)]">
          {t("docs.byAuthor", { name: page.author_name ?? t("docs.deletedUser") })}
          {others.length
            ? ` · ${t("docs.withContributors", {
                names: others.map((person) => person.display_name).join(", "),
              })}`
            : ""}
        </p>
      </div>
    </header>
  );
}

/** Choosing the icon and cover. */
function LookButtons({ page }: { page: DocPage }) {
  const { updatePageSettings } = useDocMutations();
  const [opened, setOpened] = useState<"icon" | "cover" | null>(null);
  const [uploading, setUploading] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);

  function save(settings: { icon?: string | null; cover?: string | null }) {
    setOpened(null);
    updatePageSettings.mutate(
      { pageId: page.id, ...settings },
      { onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")) },
    );
  }

  async function uploadCover(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      const image = await apiClient.uploadDocImage(page.doc_id, file);
      save({ cover: `attachment:${image.id}` });
    } catch (error) {
      notifyApiError(error, t("docs.couldNotUpload"));
    } finally {
      setUploading(false);
    }
  }

  return (
    <Group gap="xs" mb={4}>
      <Popover
        opened={opened === "icon"}
        onChange={(isOpen) => setOpened(isOpen ? "icon" : null)}
        trapFocus
        shadow="md"
        position="bottom-start"
      >
        <Popover.Target>
          <Button
            size="compact-sm"
            variant="subtle"
            color="gray"
            onClick={() => setOpened(opened === "icon" ? null : "icon")}
          >
            {page.icon ? t("docs.changeIcon") : t("docs.addIcon")}
          </Button>
        </Popover.Target>
        <Popover.Dropdown>
          <div className="grid grid-cols-8 gap-1">
            {ICONS.map((icon) => (
              <button
                key={icon}
                type="button"
                className="h-9 w-9 rounded-md text-xl hover:bg-[var(--app-surface-muted)]"
                aria-label={icon}
                aria-pressed={icon === page.icon}
                onClick={() => save({ icon })}
              >
                {icon}
              </button>
            ))}
          </div>
          {page.icon ? (
            <Button
              size="compact-sm"
              variant="subtle"
              color="red"
              mt="xs"
              onClick={() => save({ icon: null })}
            >
              {t("docs.removeIcon")}
            </Button>
          ) : null}
        </Popover.Dropdown>
      </Popover>

      <Popover
        opened={opened === "cover"}
        onChange={(isOpen) => setOpened(isOpen ? "cover" : null)}
        trapFocus
        shadow="md"
        position="bottom-start"
      >
        <Popover.Target>
          <Button
            size="compact-sm"
            variant="subtle"
            color="gray"
            loading={uploading}
            onClick={() => setOpened(opened === "cover" ? null : "cover")}
          >
            {page.cover ? t("docs.changeCover") : t("docs.addCover")}
          </Button>
        </Popover.Target>
        <Popover.Dropdown>
          <div className="grid grid-cols-5 gap-2">
            {COLOR_NAMES.map((name: ColorName) => (
              <button
                key={name}
                type="button"
                className="h-9 w-11 rounded-md border border-[var(--app-border)]"
                style={{ background: coverColor(name) ?? undefined }}
                aria-label={colorName(name)}
                title={colorName(name)}
                aria-pressed={page.cover === name}
                onClick={() => save({ cover: name })}
              />
            ))}
          </div>
          <Group gap="xs" mt="sm">
            <Button
              size="compact-sm"
              variant="light"
              onClick={() => {
                setOpened(null);
                imageInput.current?.click();
              }}
            >
              {t("docs.uploadCover")}
            </Button>
            {page.cover ? (
              <Button
                size="compact-sm"
                variant="subtle"
                color="red"
                onClick={() => save({ cover: null })}
              >
                {t("docs.removeCover")}
              </Button>
            ) : null}
          </Group>
        </Popover.Dropdown>
      </Popover>
      <input
        ref={imageInput}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/gif,image/webp"
        onChange={(event) => {
          void uploadCover(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }}
      />
    </Group>
  );
}
