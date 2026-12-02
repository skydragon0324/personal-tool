import { ActionIcon, Menu } from "@mantine/core";
import { useState, type ReactNode } from "react";

import { DotsIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";
import { useRouter } from "@/lib/navigation";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { useDocMutations } from "../hooks/use-docs";
import { useDocsBase } from "../hooks/use-docs-base";
import { canEdit, type DocSummary } from "../types";
import { flushSessions } from "../utils/open-sessions";
import { docHref } from "../utils/page-tree";
import { runExport } from "../hooks/use-doc-files";
import type { ExportFormat } from "../utils/doc-export";
import { DuplicateDocModal, SaveTemplateModal, TitleModal } from "./doc-dialogs";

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

/** Saves edits to these pages, and to synced blocks. If that fails, says so and returns false. */
export async function saveBefore(pageIds: string[]): Promise<boolean> {
  if (await flushSessions(pageIds)) return true;
  notifyApiError(new Error(t("docs.saveFirst")), t("docs.saveFirst"));
  return false;
}

/** Export as a file, or print. */
export function ExportItems({ onExport }: { onExport: (format: ExportFormat) => void }) {
  return (
    <>
      <Menu.Divider />
      <Menu.Item onClick={() => onExport("html")}>{t("docs.exportHtml")}</Menu.Item>
      <Menu.Item onClick={() => onExport("markdown")}>{t("docs.exportMarkdown")}</Menu.Item>
      <Menu.Item onClick={() => onExport("pdf")}>{t("docs.exportPdf")}</Menu.Item>
    </>
  );
}

/** Everything that can be done with a whole document, for whoever is allowed to. */
export function DocMenu({
  doc,
  pageIds = [],
  extraItems,
  target,
}: {
  doc: DocSummary;
  pageIds?: string[];
  /** Added at the start. */
  extraItems?: ReactNode;
  /** Another button to open it with. */
  target?: ReactNode;
}) {
  const router = useRouter();
  const base = useDocsBase();
  const { rename, duplicate, setArchived, setFavorite, updateSettings, saveTemplate } =
    useDocMutations();
  const [renaming, setRenaming] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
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

  async function changeSettings(settings: { is_wiki?: boolean; is_protected?: boolean }) {
    // Once it is protected, its pages can no longer be saved.
    if (settings.is_protected && !(await saveBefore(pageIds))) return;
    updateSettings.mutate(
      { docId: doc.id, ...settings },
      { onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")) },
    );
  }

  async function startSavingTemplate() {
    if (await saveBefore(pageIds)) setSavingTemplate(true);
  }

  async function startDuplicating() {
    if (await saveBefore(pageIds)) setDuplicating(true);
  }

  return (
    <>
      <Menu shadow="md" position="bottom-end" withinPortal returnFocus>
        <Menu.Target>
          {target ?? (
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label={t("docs.menuFor", { title: doc.title })}
            >
              <DotsIcon />
            </ActionIcon>
          )}
        </Menu.Target>
        <Menu.Dropdown>
          {extraItems ? (
            <>
              {extraItems}
              <Menu.Divider />
            </>
          ) : null}
          <Menu.Item
            onClick={() =>
              setFavorite.mutate(
                { docId: doc.id, favorite: !doc.is_favorite },
                { onError: (error) => notifyApiError(error, t("docs.couldNotUpdate")) },
              )
            }
          >
            {doc.is_favorite ? t("docs.removeFavorite", { title: doc.title }) : t("docs.addFavorite", { title: doc.title })}
          </Menu.Item>
          {canEdit(doc.role) && !archived && !doc.is_protected ? (
            <Menu.Item onClick={() => setRenaming(true)}>{t("status.rename")}</Menu.Item>
          ) : null}
          <Menu.Item onClick={() => void startDuplicating()}>{t("task.duplicate")}</Menu.Item>
          <Menu.Item onClick={() => void copyLink(docHref(doc.id))}>{t("docs.copyLink")}</Menu.Item>
          {doc.template_kind ? null : (
            <Menu.Item onClick={() => void startSavingTemplate()}>
              {t("docs.saveTemplate")}
            </Menu.Item>
          )}
          <ExportItems
            onExport={(format) =>
              void runExport({ docId: doc.id }, format, doc.title, pageIds)
            }
          />
          {doc.role === "manage" ? (
            <>
              <Menu.Divider />
              {archived || doc.template_kind ? null : (
                <Menu.Item onClick={() => void changeSettings({ is_wiki: !doc.is_wiki })}>
                  {doc.is_wiki ? t("docs.removeWiki") : t("docs.makeWiki")}
                </Menu.Item>
              )}
              {archived ? null : (
                <Menu.Item
                  onClick={() => void changeSettings({ is_protected: !doc.is_protected })}
                >
                  {doc.is_protected ? t("docs.unprotectDoc") : t("docs.protectDoc")}
                </Menu.Item>
              )}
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
      <SaveTemplateModal
        source={
          savingTemplate ? { title: doc.title, boardId: doc.board_id, kind: "doc" } : null
        }
        submitting={saveTemplate.isPending}
        onClose={() => setSavingTemplate(false)}
        onSubmit={(title, boardId) =>
          saveTemplate.mutate(
            { docId: doc.id, title, board_id: boardId },
            {
              onSuccess: () => {
                setSavingTemplate(false);
                notifySuccess(t("docs.templateSaved", { title }));
              },
              onError: (error) => notifyApiError(error, t("docs.couldNotSaveTemplate")),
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
                router.push(docHref(copy.id, base));
              },
              onError: (error) => notifyApiError(error, t("docs.couldNotDuplicate")),
            },
          )
        }
      />
    </>
  );
}
