import { useState } from "react";

import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { saveBefore } from "../components/doc-actions";
import { exportDocument, type ExportFormat, type ExportSource } from "../utils/doc-export";
import { readImport } from "../utils/doc-import";
import { ImportError } from "../utils/import-error";
import { useDocMutations } from "./use-docs";

function showImportError(error: unknown): void {
  if (!(error instanceof ImportError)) {
    notifyApiError(error, t("docs.couldNotImport"));
    return;
  }
  const text = {
    type: t("docs.importType"),
    size: t("docs.importSize"),
    read: t("docs.couldNotImport"),
    word: t("docs.importWord"),
    password: t("docs.importPassword"),
  }[error.problem];
  notifyApiError(new Error(text), t("docs.couldNotImport"));
}

function showImported(title: string, imagesLeftOut: number): void {
  notifySuccess(
    imagesLeftOut
      ? t("docs.importedWithoutImages", { title, count: imagesLeftOut })
      : t("docs.imported", { title }),
  );
}

async function read(docId: string, file: File) {
  const page = await readImport(file, async (image) => {
    const uploaded = await apiClient.uploadDocImage(docId, image);
    return uploaded.download_url;
  });
  return { ...page, title: page.title || t("docs.untitledPage") };
}

/** Importing files on this device as pages. Each returns null if it did not work, and says so. */
export function useImport() {
  const { create, addPage } = useDocMutations();
  const [importing, setImporting] = useState(false);

  async function run<T>(work: () => Promise<T>): Promise<T | null> {
    setImporting(true);
    try {
      return await work();
    } catch (error) {
      showImportError(error);
      return null;
    } finally {
      setImporting(false);
    }
  }

  return {
    importing,
    importPage: (docId: string, parentId: string | null, file: File) =>
      run(async () => {
        const { title, content, imagesLeftOut } = await read(docId, file);
        const page = await addPage.mutateAsync({ docId, title, parentId, content });
        showImported(title, imagesLeftOut);
        return page;
      }),
    importDoc: (boardId: string, file: File) =>
      run(async () => {
        // Check the file before making a document for it. Its images go in that document.
        const checked = await readImport(file, () => Promise.reject(new Error("not yet")));
        const title = checked.title || t("docs.untitledPage");
        const doc = await create.mutateAsync({
          board_id: boardId,
          title,
          first_page_title: title,
        });
        const { content, imagesLeftOut } = await read(doc.id, file);
        const imported = await addPage.mutateAsync({
          docId: doc.id,
          title,
          parentId: null,
          content,
        });
        // The new document's first page is empty, so only the imported one is needed.
        await apiClient.deleteDocPage(doc.pages[0].id, "move");
        showImported(title, imagesLeftOut);
        return imported;
      }),
  };
}

/** Downloads or prints a page or document, after saving the edits to `pageIds`. */
export async function runExport(
  source: ExportSource,
  format: ExportFormat,
  title: string,
  pageIds: string[],
): Promise<void> {
  if (!(await saveBefore(pageIds))) return;
  try {
    await exportDocument(source, format, title);
  } catch (error) {
    notifyApiError(error, t("docs.couldNotExport"));
  }
}
