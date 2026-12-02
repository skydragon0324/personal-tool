import { getSchema } from "@tiptap/core";
import { DOMParser as ProseMirrorParser } from "@tiptap/pm/model";

import type { TiptapJSON } from "@/features/board/types";

import { docSchema } from "../editor/doc-schema";
import { tableFromText, tableHtml } from "../editor/table-data";
import { isAllowedImage } from "./doc-content";
import { ImportError } from "./import-error";

export const IMPORT_TYPES = ".doc,.docx,.md,.markdown,.html,.htm,.txt,.csv,.tsv";
const MAX_IMPORT_BYTES = 10_000_000;
const TITLE_MAX = 160;

export interface ImportedPage {
  title: string;
  content: TiptapJSON;
  /** How many images were left out, because they are on another site or could not be read. */
  imagesLeftOut: number;
}

/** Reads HTML without running or loading anything in it. */
function parseHtml(html: string): HTMLElement {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  body
    .querySelectorAll("script, style, template, noscript, iframe, object, embed, svg, head, title")
    .forEach((element) => element.remove());
  // These only mean something in the app they were copied from.
  body
    .querySelectorAll(
      "[data-task-reference], [data-page-reference], [data-synced-block], [data-file-attachment]",
    )
    .forEach((element) => element.replaceWith(element.textContent ?? ""));
  return body;
}

/** Turns "[x] item" lists from Markdown, and lists with checkboxes from HTML, into checklists. */
function convertChecklists(body: HTMLElement): void {
  for (const list of Array.from(body.querySelectorAll("ul"))) {
    const items = Array.from(list.children).filter((child) => child.tagName === "LI");
    const states = items.map((item) => {
      const box = item.querySelector<HTMLInputElement>(
        ":scope > input[type=checkbox], :scope > p:first-child > input[type=checkbox], :scope > label > input[type=checkbox]",
      );
      if (box) return { checked: box.hasAttribute("checked"), clean: () => box.remove() };
      const block = item.firstElementChild?.tagName === "P" ? item.firstElementChild : item;
      const text = Array.from(block.childNodes).find((node) => node.textContent?.trim());
      const mark =
        text?.nodeType === Node.TEXT_NODE ? /^\s*\[([ xX])\]\s+/.exec(text.textContent ?? "") : null;
      if (!text || !mark) return null;
      return {
        checked: mark[1] !== " ",
        clean: () => {
          text.textContent = (text.textContent ?? "").slice(mark[0].length);
        },
      };
    });
    if (!states.length || states.some((state) => state === null)) continue;
    list.setAttribute("data-type", "taskList");
    states.forEach((state, index) => {
      items[index].setAttribute("data-type", "taskItem");
      items[index].setAttribute("data-checked", String(state?.checked));
      state?.clean();
    });
  }
}

function renameHeading(heading: Element, level: number): void {
  // In its own document. Moving an image to this page's document would load it.
  const renamed = heading.ownerDocument.createElement(`h${Math.min(Math.max(level, 1), 4)}`);
  renamed.append(...Array.from(heading.childNodes));
  heading.replaceWith(renamed);
}

/**
 * Takes the page's title out of the text. If the file starts with its only top heading, that is the
 * title, and the headings below it move up a level.
 */
function takeTitle(body: HTMLElement, fileName: string): string {
  const name = fileName.replace(/\.[^.]+$/, "").trim();
  const headings = Array.from(body.querySelectorAll("h1, h2, h3, h4, h5, h6"));
  const top = headings.filter((heading) => heading.tagName === "H1");
  const first = headings[0];
  const isFirst = () => {
    const before = document.createRange();
    before.setStart(body, 0);
    before.setEndBefore(first);
    return !before.toString().trim();
  };
  const title = first?.textContent?.trim().replace(/\s+/g, " ") ?? "";
  const hasTitle = top.length === 1 && top[0] === first && title !== "" && isFirst();
  if (hasTitle) first.remove();
  for (const heading of hasTitle ? headings.slice(1) : headings) {
    renameHeading(heading, Number(heading.tagName[1]) - (hasTitle ? 1 : 0));
  }
  return (hasTitle ? title : name).slice(0, TITLE_MAX).trim();
}

/** A file from an image that is stored inside the HTML. */
function embeddedImage(src: string, index: number): File | null {
  const match = /^data:(image\/(png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(src);
  if (!match) return null;
  try {
    const bytes = Uint8Array.from(atob(match[3]), (character) => character.charCodeAt(0));
    const extension = match[2] === "jpeg" ? "jpg" : match[2];
    return new File([bytes], `image-${index + 1}.${extension}`, { type: match[1] });
  } catch {
    return null;
  }
}

async function convertImages(
  body: HTMLElement,
  upload: (file: File) => Promise<string>,
): Promise<number> {
  let leftOut = 0;
  for (const [index, image] of Array.from(body.querySelectorAll("img")).entries()) {
    // As it is written. `image.src` would add this app's address.
    const src = image.getAttribute("src") ?? "";
    const file = isAllowedImage(src) ? null : embeddedImage(src, index);
    let stored = isAllowedImage(src) ? src : null;
    if (file) {
      try {
        stored = await upload(file);
      } catch {
        // Import the rest anyway, and say that an image is missing.
      }
    }
    if (stored) {
      image.setAttribute("src", stored);
    } else {
      image.replaceWith(image.getAttribute("alt") ?? "");
      leftOut += 1;
    }
  }
  return leftOut;
}

function textToHtml(text: string): string {
  const body = document.createElement("div");
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const paragraph = document.createElement("p");
    paragraph.textContent = line;
    body.append(paragraph);
  }
  return body.innerHTML;
}

async function toHtml(file: File, extension: string): Promise<string> {
  if (extension === "doc" || extension === "docx") {
    const { wordToHtml } = await import("./word-import");
    return wordToHtml(await readBytes(file));
  }
  const text = await readText(file);
  switch (extension) {
    case "md":
    case "markdown": {
      const { default: MarkdownIt } = await import("markdown-it");
      // Without raw HTML, so Markdown only makes what Markdown can.
      return new MarkdownIt({ html: false, linkify: false }).render(text);
    }
    case "html":
    case "htm":
      return text;
    case "csv":
    case "tsv": {
      const rows = tableFromText(text, extension === "csv");
      return rows ? tableHtml(rows) : textToHtml(text);
    }
    default:
      return textToHtml(text);
  }
}

/** Reads a file on this device as a page. Anything a page cannot contain is left out. */
export async function readImport(
  file: File,
  upload: (image: File) => Promise<string>,
): Promise<ImportedPage> {
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? "";
  if (!IMPORT_TYPES.split(",").includes(`.${extension}`)) throw new ImportError("type");
  if (file.size > MAX_IMPORT_BYTES) throw new ImportError("size");

  const body = parseHtml(await toHtml(file, extension));
  convertChecklists(body);
  const title = takeTitle(body, file.name);
  const imagesLeftOut = await convertImages(body, upload);
  const schema = getSchema(docSchema());
  const content = ProseMirrorParser.fromSchema(schema).parse(body);
  return { title, content: content.toJSON() as TiptapJSON, imagesLeftOut };
}

async function readText(file: File): Promise<string> {
  const text = await read((reader) => reader.readAsText(file));
  return String(text).replace(/^\uFEFF/, "");
}

async function readBytes(file: File): Promise<Uint8Array> {
  const bytes = await read((reader) => reader.readAsArrayBuffer(file));
  return new Uint8Array(bytes as ArrayBuffer);
}

function read(start: (reader: FileReader) => void): Promise<FileReader["result"]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new ImportError("read"));
    start(reader);
  });
}
