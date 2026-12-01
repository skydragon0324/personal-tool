// Not import(), so the build leaves out the rest of the package, such as its viewer.
import {
  parseMsDoc,
  type InlineNode,
  type MsDocBlock,
  type MsDocParseResult,
  type ParagraphBlock,
  type TableBlock,
} from "@file-viewer/doc";
import CFB from "cfb";

import { ImportError } from "./import-error";
import { readListKinds, type ListKinds } from "./word-lists";

const WORD_DOCUMENT = 0xa5ec;
const STYLES = ["u => u", "p[style-name='Title'] => h1.word-title:fresh"];

/**
 * Turns a Word file into HTML, on this device. Its result must be cleaned like any other HTML.
 * The kind of file comes from what is in it, because some programs save other kinds as .doc.
 */
export async function wordToHtml(bytes: Uint8Array): Promise<string> {
  const start = String.fromCharCode(...bytes.subarray(0, 8));
  try {
    let html: string;
    if (start.startsWith("PK")) html = await docxToHtml(bytes);
    else if (start === "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") html = docToHtml(bytes);
    else throw new ImportError("word");
    return tidy(html);
  } catch (error) {
    // The readers have errors of their own for files they cannot read.
    throw error instanceof ImportError ? error : new ImportError("word");
  }
}

async function docxToHtml(bytes: Uint8Array): Promise<string> {
  const [{ default: mammoth }, { default: JSZip }] = await Promise.all([
    import("mammoth"),
    import("jszip"),
  ]);
  // Mammoth would show hidden text.
  const zip = await JSZip.loadAsync(bytes);
  for (const part of zip.file(/^word\/[^/]+\.xml$/)) {
    const xml = await part.async("string");
    if (xml.includes("w:vanish")) zip.file(part.name, withoutHiddenText(xml));
  }
  const result = await mammoth.convertToHtml(
    { arrayBuffer: await zip.generateAsync({ type: "arraybuffer" }) },
    { styleMap: STYLES, includeEmbeddedStyleMap: false, externalFileAccess: false },
  );
  return result.value;
}

/** Part of a .docx file, without the text that is hidden in Word. */
function withoutHiddenText(xml: string): string {
  const part = new DOMParser().parseFromString(xml, "application/xml");
  for (const hidden of Array.from(part.getElementsByTagName("w:vanish"))) {
    const run = hidden.parentElement?.parentElement;
    const isOff = ["0", "false", "off"].includes(hidden.getAttribute("w:val") ?? "");
    if (isOff || run?.tagName !== "w:r") continue;
    // Only its content: what is next to it can be part of a link.
    for (const child of Array.from(run.children)) {
      if (["w:t", "w:drawing", "w:pict", "w:sym"].includes(child.tagName)) child.remove();
    }
  }
  return new XMLSerializer().serializeToString(part);
}

function docToHtml(bytes: Uint8Array): string {
  const container = CFB.read(bytes, { type: "array" });
  const stream = (name: string) => {
    const content = CFB.find(container, name)?.content;
    return content ? Uint8Array.from(content) : null;
  };
  // A .docx file with a password is kept inside this kind of file.
  if (stream("/EncryptedPackage")) throw new ImportError("password");
  const word = stream("/WordDocument");
  if (!word || word.length < 12) throw new ImportError("word");
  const flags = word[10] | (word[11] << 8);
  if ((word[0] | (word[1] << 8)) === WORD_DOCUMENT && flags & 0x0100) {
    throw new ImportError("password");
  }

  const parsed = parseMsDoc(bytes);
  // 0 is for HTML that is kept inside a .doc file. Anything else is from before Word 97.
  if (![0, WORD_DOCUMENT].includes(parsed.meta.fib.wIdent)) throw new ImportError("word");
  let lists: ListKinds = new Map();
  try {
    const table = stream(flags & 0x0200 ? "/1Table" : "/0Table");
    if (table) lists = readListKinds(word, table);
  } catch {
    // The text is fine, so import it with bullets.
  }
  return docBlocksToHtml(parsed, lists);
}

/** The blocks of a .doc file as HTML. */
export function docBlocksToHtml(
  { blocks, styles }: Pick<MsDocParseResult, "blocks" | "styles">,
  lists: ListKinds,
): string {
  // Not the page's document, so nothing is loaded.
  const page = document.implementation.createHTMLDocument("");
  const basedOn = new Map(styles.map((style) => [style.istd, style.basedOn]));

  /** Styles 1 to 9 are always the headings, in every language. Others can be based on them. */
  function headingLevel(styleId: number): number | null {
    let id: number | undefined = styleId;
    for (let step = 0; step < 10 && id !== undefined; step += 1) {
      if (id >= 1 && id <= 9) return Math.min(id, 6);
      id = basedOn.get(id);
    }
    return null;
  }

  function addBlocks(parent: HTMLElement, children: MsDocBlock[]) {
    let open: { list: HTMLElement; level: number; id: number; numbered: boolean }[] = [];

    /** The list for an item, inside the item before it when it is at a deeper level. */
    function listFor(id: number, level: number): HTMLElement {
      const levels = lists.get(id) ?? [];
      const numbered = levels[Math.min(level, levels.length - 1)] ?? false;
      while (open.length && open[open.length - 1].level > level) open.pop();
      const last = open[open.length - 1];
      if (last?.level === level) {
        if (last.id === id && last.numbered === numbered) return last.list;
        open.pop();
      }
      const list = page.createElement(numbered ? "ol" : "ul");
      const above = open[open.length - 1]?.list.lastElementChild;
      (above ?? parent).append(list);
      open.push({ list, level, id, numbered });
      return list;
    }

    for (const block of children) {
      if (block.type === "paragraph") {
        const inlines = block.inlines.filter(isShown);
        // As with .docx files, empty lines are left out.
        if (!inlines.some((inline) => inline.type !== "text" || inline.text.trim())) continue;
        const { listId, listLevel = 0 } = block.paraState;
        const heading = headingLevel(block.styleId);
        const isItem = !heading && Boolean(listId);
        if (!isItem) open = [];
        const item = isItem ? listFor(listId!, listLevel).appendChild(page.createElement("li")) : parent;
        const element = item.appendChild(page.createElement(tagFor(block, heading)));
        if (/^title$/i.test(block.styleName)) element.className = "word-title";
        addInlines(element, inlines);
      } else if (block.type === "table") {
        open = [];
        addTable(parent, block);
      }
      // What is left are files inside the document, which a page cannot show.
    }
  }

  function addTable(parent: HTMLElement, { rows }: TableBlock) {
    const body = parent
      .appendChild(page.createElement("table"))
      .appendChild(page.createElement("tbody"));
    for (const row of rows) {
      const line = body.appendChild(page.createElement("tr"));
      for (const cell of row.cells) {
        // Part of a merged cell that has already been added
        if (cell.hidden) continue;
        const element = page.createElement(row.state.header ? "th" : "td");
        element.colSpan = cell.colspan ?? 1;
        element.rowSpan = cell.rowspan ?? 1;
        line.append(element);
        addBlocks(element, cell.blocks ?? cell.paragraphs);
      }
    }
  }

  function addInlines(parent: HTMLElement, inlines: InlineNode[]) {
    for (const inline of inlines) {
      if (inline.type === "lineBreak") {
        parent.append(page.createElement("br"));
      } else if (inline.type === "image") {
        const image = page.createElement("img");
        image.setAttribute("src", inline.asset.dataUrl);
        parent.append(image);
      } else if (inline.type === "text") {
        // Word uses the other control characters as marks, such as where a footnote is.
        // eslint-disable-next-line no-control-regex
        let node: Node = page.createTextNode(inline.text.replace(/[\u0000-\u0008\u000b-\u001f]/g, ""));
        const wrap = (tag: string) => {
          const element = page.createElement(tag);
          element.append(node);
          node = element;
          return element;
        };
        const { bold, italic, strike, doubleStrike, underline } = inline.style;
        if (bold) wrap("strong");
        if (italic) wrap("em");
        if (strike || doubleStrike) wrap("s");
        if (inline.href) wrap("a").setAttribute("href", inline.href);
        else if (underline) wrap("u");
        parent.append(node);
      }
    }
  }

  addBlocks(page.body, blocks);
  return page.body.innerHTML;
}

/** Not hidden, and not deleted with "Track changes" on. */
function isShown({ style }: InlineNode): boolean {
  return !style?.hidden && !style?.revisionDeleted;
}

function tagFor(block: ParagraphBlock, heading: number | null): string {
  if (/^title$/i.test(block.styleName)) return "h1";
  return heading ? `h${heading}` : "p";
}

/** Changes what only makes sense in Word into what a page has. */
function tidy(html: string): string {
  // New elements must be made in this document too. The page's own would load their images.
  const page = new DOMParser().parseFromString(html, "text/html");
  const { body } = page;

  // Word's title is above its headings, so move them all down a level.
  if (body.querySelector(".word-title")) {
    for (const heading of Array.from(body.querySelectorAll("h1, h2, h3, h4, h5"))) {
      if (heading.classList.contains("word-title")) continue;
      const lower = page.createElement(`h${Number(heading.tagName[1]) + 1}`);
      lower.append(...Array.from(heading.childNodes));
      heading.replaceWith(lower);
    }
  }

  // Links inside the file, such as to a footnote and back
  for (const link of Array.from(body.querySelectorAll('a[href^="#"]'))) {
    if (link.textContent === "↑") link.remove();
    else link.replaceWith(...Array.from(link.childNodes));
  }

  // Paragraphs that start with a checkbox become a checklist.
  for (const paragraph of Array.from(body.querySelectorAll("p"))) {
    const checked = takeCheckbox(paragraph);
    if (checked === null) continue;
    const before = paragraph.previousElementSibling;
    const list = before?.matches("ul.word-checklist") ? before : page.createElement("ul");
    list.className = "word-checklist";
    if (list !== before) paragraph.before(list);
    const item = page.createElement("li");
    const box = page.createElement("input");
    box.type = "checkbox";
    if (checked) box.setAttribute("checked", "");
    item.append(paragraph);
    paragraph.prepend(box);
    list.append(item);
  }
  // Those in the middle of text stay there, as text.
  for (const box of Array.from(body.querySelectorAll("input"))) {
    if (!box.closest("ul.word-checklist")) box.replaceWith(box.hasAttribute("checked") ? "☒" : "☐");
  }
  return body.innerHTML;
}

/** Removes the checkbox that a paragraph starts with, and returns if it was checked. */
function takeCheckbox(paragraph: Element): boolean | null {
  if (paragraph.closest("li")) return null;
  const first = Array.from(paragraph.childNodes).find(
    (node) => node.nodeType === Node.ELEMENT_NODE || node.textContent?.trim(),
  );
  if (first instanceof Element && first.matches("input[type=checkbox]")) {
    const checked = first.hasAttribute("checked");
    first.remove();
    return checked;
  }
  const mark = first?.nodeType === Node.TEXT_NODE ? /^\s*([☐☑☒])\s*/.exec(first.textContent ?? "") : null;
  if (!first || !mark) return null;
  first.textContent = (first.textContent ?? "").slice(mark[0].length);
  return mark[1] !== "☐";
}
