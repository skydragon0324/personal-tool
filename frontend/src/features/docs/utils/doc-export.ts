import { apiClient } from "@/lib/api-client";

export type ExportFormat = "html" | "markdown" | "pdf";
export type ExportSource = { docId: string } | { pageId: string };

function download(text: string, type: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers start the download a little later.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Opens the browser's print window, which can also save a PDF. */
function print(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    // No scripts can run in it. The other two are needed to print it.
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.className = "doc-print-frame";
    frame.srcdoc = html;
    frame.onload = () => {
      const view = frame.contentWindow;
      if (!view) {
        frame.remove();
        reject(new Error("The page could not be printed"));
        return;
      }
      view.addEventListener("afterprint", () => setTimeout(() => frame.remove(), 1000));
      view.focus();
      view.print();
      resolve();
    };
    document.body.append(frame);
  });
}

/** Exports a page, or a whole document. The server only includes what this person can open. */
export async function exportDocument(
  source: ExportSource,
  format: ExportFormat,
  title: string,
): Promise<void> {
  const name = title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 100) || "document";
  if (format === "markdown") {
    download(await apiClient.exportDoc(source, "markdown"), "text/markdown", `${name}.md`);
    return;
  }
  const html = await apiClient.exportDoc(source, "html");
  if (format === "html") download(html, "text/html", `${name}.html`);
  else await print(html);
}
