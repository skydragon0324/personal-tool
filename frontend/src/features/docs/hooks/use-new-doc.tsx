import { useRef, useState, type ReactNode } from "react";

import { t } from "@/i18n";
import { useRouter } from "@/lib/navigation";
import { notifyApiError } from "@/lib/notify";
import { newUuid } from "@/lib/uuid";

import { BoardModal, NewDocModal } from "../components/doc-dialogs";
import type { DocDetail } from "../types";
import { IMPORT_TYPES } from "../utils/doc-import";
import { boardDocsHref, docHref, DOCS_BASE, pageHref } from "../utils/page-tree";
import { useImport } from "./use-doc-files";
import { useDocMutations } from "./use-docs";

export interface NewDocActions {
  /** Opens the form, optionally with a template already chosen. */
  startCreating: (templateId?: string) => void;
  /** Asks for a file to make a document from. */
  startImport: () => void;
  importing: boolean;
}

/**
 * Creating and importing documents, the same way on the main Documents page and on a board.
 * With `board`, they go on that board. Otherwise, the user chooses one. Show `dialogs` on the page.
 */
export function useNewDoc(board: { id: string; name: string } | null): {
  actions: NewDocActions;
  dialogs: ReactNode;
} {
  const router = useRouter();
  const base = board ? boardDocsHref(board.id) : DOCS_BASE;
  const { create, createFromTemplate } = useDocMutations();
  const { importing, importDoc } = useImport();
  const importInput = useRef<HTMLInputElement>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [opened, setOpened] = useState(false);
  const [templateId, setTemplateId] = useState<string | null>(null);
  // The same one for every try in the same form. If the server created the document but its reply
  // was lost, trying again then opens that document instead of creating a second one.
  const requestId = useRef("");

  function startCreating(template: string | null = null) {
    requestId.current = newUuid();
    setTemplateId(template);
    setOpened(true);
  }

  function createDoc(title: string, boardId: string, template: string | null) {
    const doc = { title, board_id: boardId, request_id: requestId.current };
    const options = {
      onSuccess: (created: DocDetail) => {
        setOpened(false);
        router.push(docHref(created.id, base));
      },
      // The form stays open with everything in it.
      onError: (error: unknown) => notifyApiError(error, t("docs.couldNotCreate")),
    };
    if (template) createFromTemplate.mutate({ templateId: template, ...doc }, options);
    else create.mutate({ ...doc, first_page_title: title }, options);
  }

  async function importTo(boardId: string, file: File) {
    const page = await importDoc(boardId, file);
    setImportFile(null);
    if (page) router.push(pageHref(page.doc_id, page.id, base));
  }

  return {
    actions: {
      startCreating: (template) => startCreating(template),
      startImport: () => importInput.current?.click(),
      importing,
    },
    dialogs: (
      <>
        <NewDocModal
          opened={opened}
          board={board}
          submitting={create.isPending || createFromTemplate.isPending}
          initialTemplate={templateId}
          onClose={() => setOpened(false)}
          onSubmit={createDoc}
        />
        <input
          ref={importInput}
          type="file"
          hidden
          accept={IMPORT_TYPES}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0] ?? null;
            // So the same file can be chosen again.
            event.currentTarget.value = "";
            if (file && board) void importTo(board.id, file);
            else setImportFile(file);
          }}
        />
        <BoardModal
          opened={importFile !== null}
          heading={t("docs.importTitle", { name: importFile?.name ?? "" })}
          body={t("docs.boardHint")}
          submitLabel={t("docs.importFile")}
          submitting={importing}
          onClose={() => setImportFile(null)}
          onSubmit={(boardId) => {
            if (importFile) void importTo(boardId, importFile);
          }}
        />
      </>
    ),
  };
}
