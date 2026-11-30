import { ActionIcon, Menu, Tooltip } from "@mantine/core";
import { useState } from "react";

import { DotsIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";
import { useRouter } from "@/lib/navigation";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { useDocMutations } from "../hooks/use-docs";
import { canEdit, type DocSummary } from "../types";
import { findSession } from "../utils/page-session";
import { docHref } from "../utils/page-tree";
import { DuplicateDocModal, TitleModal } from "./doc-dialogs";

/** Copies the full address of a page in this app. */
export async function copyLink(path: string): Promise<void> {
  const link = `${window.location.origin}${path}`;
  try {
    // Browsers only allow this on HTTPS and localhost.
    await navigator.clipboard.writeText(link);
    notifySuccess(t("docs.linkCopied"));
  } catch {
    window.prompt(t("docs.copyLinkPrompt"), link);
  }
}

/** Saves edits to these pages. If that fails, says so and returns false. */
export async function saveBefore(pageIds: string[]): Promise<boolean> {
  const results = await Promise.all(
    pageIds.map((id) => findSession(id)?.flush() ?? Promise.resolve(true)),
  );
  if (results.every(Boolean)) return true;
  notifyApiError(new Error(t("docs.saveFirst")), t("docs.saveFirst"));
  return false;
}

export function FavoriteButton({ doc }: { doc: DocSummary }) {
  const { setFavorite } = useDocMutations();
  const label = doc.is_favorite
    ? t("docs.removeFavorite", { title: doc.title })
    : t("docs.addFavorite", { title: doc.title });
  return (
    <Tooltip label={label} withinPortal>
      <ActionIcon
        variant="subtle"
        color={doc.is_favorite ? "yellow" : "gray"}
        aria-label={label}
        aria-pressed={doc.is_favorite}
        loading={setFavorite.isPending}
        onClick={() =>
          setFavorite.mutate(
            { docId: doc.id, favorite: !doc.is_favorite },
            { onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")) },
          )
        }
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill={doc.is_favorite ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="m12 3 2.800 5.700 6.200.9-4.500 4.400 1.100 6.200-5.600-2.900-5.600 2.900 1.100-6.200L3 9.600l6.200-.9Z" />
        </svg>
      </ActionIcon>
    </Tooltip>
  );
}

/** Rename, duplicate, copy the link, and archive or restore, for whoever is allowed to. */
export function DocMenu({ doc, pageIds = [] }: { doc: DocSummary; pageIds?: string[] }) {
  const router = useRouter();
  const { rename, duplicate, setArchived } = useDocMutations();
  const [renaming, setRenaming] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const archived = doc.archived_at !== null;

  async function toggleArchived() {
    // Once it is archived, its pages can no longer be saved.
    if (!archived && !(await saveBefore(pageIds))) return;
    setArchived.mutate(
      { docId: doc.id, archived: !archived },
      {
        onSuccess: () =>
          notifySuccess(t(archived ? "docs.restored" : "docs.archived", { title: doc.title })),
        onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")),
      },
    );
  }

  async function startDuplicating() {
    if (await saveBefore(pageIds)) setDuplicating(true);
  }

  return (
    <>
      <Menu shadow="md" position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={t("docs.menuFor", { title: doc.title })}
          >
            <DotsIcon />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          {canEdit(doc.role) && !archived ? (
            <Menu.Item onClick={() => setRenaming(true)}>{t("status.rename")}</Menu.Item>
          ) : null}
          <Menu.Item onClick={() => void startDuplicating()}>{t("task.duplicate")}</Menu.Item>
          <Menu.Item onClick={() => void copyLink(docHref(doc.id))}>{t("docs.copyLink")}</Menu.Item>
          {doc.role === "manage" ? (
            <>
              <Menu.Divider />
              <Menu.Item onClick={() => void toggleArchived()}>
                {archived ? t("docs.restore") : t("docs.archive")}
              </Menu.Item>
            </>
          ) : null}
        </Menu.Dropdown>
      </Menu>
      <TitleModal
        opened={renaming}
        heading={t("docs.renameDoc")}
        label={t("docs.docTitle")}
        initial={doc.title}
        submitLabel={t("common.save")}
        submitting={rename.isPending}
        onClose={() => setRenaming(false)}
        onSubmit={(title) =>
          rename.mutate(
            { docId: doc.id, title },
            {
              onSuccess: () => setRenaming(false),
              onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")),
            },
          )
        }
      />
      <DuplicateDocModal
        doc={duplicating ? doc : null}
        submitting={duplicate.isPending}
        onClose={() => setDuplicating(false)}
        onSubmit={(boardId) =>
          duplicate.mutate(
            { docId: doc.id, boardId },
            {
              onSuccess: (copy) => {
                setDuplicating(false);
                router.push(docHref(copy.id));
              },
              onError: (error) => notifyApiError(error, t("docs.couldNotDuplicate")),
            },
          )
        }
      />
    </>
  );
}
