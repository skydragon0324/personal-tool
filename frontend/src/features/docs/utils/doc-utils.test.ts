import { Editor, type JSONContent } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import StarterKit from "@tiptap/starter-kit";

import type { DocPageSummary } from "../types";
import { isAllowedImage, isAllowedLink, referencedTaskIds, taskFromText } from "./doc-content";
import { DOC_EXTENSIONS, insertTaskReference, selectedText } from "./doc-extensions";
import { insertMention, matchingPeople, mentionedIds, mentionQueryAt, splitMentions } from "./mentions";
import { ancestorIds, childPages, flattenPages, subtreeIds } from "./page-tree";

const TASK = "11111111-2222-4333-8444-555555555555";
const IMAGE = `http://localhost:8000/api/v1/doc-attachments/${TASK}/download`;

const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const words = (text: string, href?: string): JSONContent => ({
  type: "text",
  text,
  ...(href === undefined ? {} : { marks: [{ type: "link", attrs: { href } }] }),
});

const editors: Editor[] = [];

function editorWith(...content: JSONContent[]): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      StarterKit,
      Image,
      Link.configure({ openOnClick: false, isAllowedUri: () => true }),
      ...DOC_EXTENSIONS,
    ],
    content: { type: "doc", content },
  });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
});

describe("the content guard", () => {
  it("removes outside images, unsafe links and broken task references, and keeps the rest", () => {
    const editor = editorWith(paragraph(words("start")));
    editor.commands.insertContentAt(editor.state.doc.content.size, [
      { type: "image", attrs: { src: "https://example.com/a.png" } },
      { type: "image", attrs: { src: IMAGE } },
      paragraph(
        words("bad", "javascript:alert(1)"),
        words("good", "https://example.com"),
        { type: "taskReference", attrs: { taskId: "nope" } },
        { type: "taskReference", attrs: { taskId: TASK } },
      ),
    ]);
    const json = JSON.stringify(editor.getJSON());
    expect(json).not.toContain("example.com/a.png");
    expect(json).not.toContain("javascript:");
    expect(json).not.toContain("nope");
    expect(json).toContain(IMAGE);
    expect(json).toContain('"href":"https://example.com"');
    expect(json).toContain('"text":"bad"');
    expect(referencedTaskIds(editor.getJSON())).toEqual([TASK]);
  });

  it.each([
    ["https://example.com", true],
    ["mailto:a@example.com", true],
    ["/docs/1", true],
    ["example.com/page", true],
    ["javascript:alert(1)", false],
    [" java\nscript:alert(1)", false],
    ["data:text/html,x", false],
    ["ftp://example.com", false],
    ["http://[broken", false],
    [null, false],
  ])("allows the link %j: %s", (href, allowed) => {
    expect(isAllowedLink(href)).toBe(allowed);
  });

  it("allows only images uploaded to a document", () => {
    expect(isAllowedImage(IMAGE)).toBe(true);
    expect(isAllowedImage(`/api/v1/doc-attachments/${TASK}/download`)).toBe(true);
    expect(isAllowedImage(`https://example.com/x?${IMAGE}`)).toBe(false);
    expect(isAllowedImage("data:image/png;base64,AAAA")).toBe(false);
  });
});

describe("task references", () => {
  it("go right after the selected text, even if the cursor has moved", () => {
    const editor = editorWith(paragraph(words("Buy paper today")), paragraph(words("End")));
    editor.commands.setTextSelection({ from: 1, to: 10 });
    const anchor = selectedText(editor);
    expect(anchor).toEqual({ from: 1, to: 10, text: "Buy paper" });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    insertTaskReference(editor, TASK, anchor);
    expect(editor.getJSON().content?.[0].content).toMatchObject([
      { text: "Buy paper " },
      { type: "taskReference", attrs: { taskId: TASK } },
      { text: "  today" },
    ]);
  });

  it("go at the end if the selected text has changed", () => {
    const editor = editorWith(paragraph(words("Buy paper today")));
    const anchor = { from: 1, to: 10, text: "Something else" };
    insertTaskReference(editor, TASK, anchor);
    const nodes = editor.getJSON().content ?? [];
    expect(nodes[0].content).toMatchObject([{ text: "Buy paper today" }]);
    expect(nodes[1].content).toMatchObject([{ type: "taskReference" }]);
  });

  it("go below a code block, which can only hold plain text", () => {
    const editor = editorWith({ type: "codeBlock", content: [words("npm ci")] });
    editor.commands.setTextSelection({ from: 1, to: 4 });
    insertTaskReference(editor, TASK, selectedText(editor));
    const nodes = editor.getJSON().content ?? [];
    expect(nodes[0]).toMatchObject({ type: "codeBlock", content: [{ text: "npm ci" }] });
    expect(nodes[1].content).toMatchObject([{ type: "taskReference", attrs: { taskId: TASK } }]);
  });

  it("survive being copied and pasted as HTML, with only the id", () => {
    const editor = editorWith(paragraph({ type: "taskReference", attrs: { taskId: TASK } }));
    const html = editor.getHTML();
    expect(html).toContain(`<span data-task-reference="${TASK}"></span>`);
    const copy = editorWith();
    copy.commands.setContent(html);
    expect(referencedTaskIds(copy.getJSON())).toEqual([TASK]);
  });

  it("need some selected text to make a task from", () => {
    const editor = editorWith(paragraph(words("Text")));
    editor.commands.setTextSelection(2);
    expect(selectedText(editor)).toBeNull();
  });
});

it("makes a task's title from the first line of the text, and keeps the rest as details", () => {
  expect(taskFromText("  Buy paper ")).toEqual({ title: "Buy paper", details: "" });
  expect(taskFromText("Buy paper\nA4, white")).toEqual({
    title: "Buy paper",
    details: "Buy paper\nA4, white",
  });
  const long = "x".repeat(200);
  expect(taskFromText(long)).toEqual({ title: "x".repeat(160), details: long });
});

it("edits tables", () => {
  const editor = editorWith(paragraph());
  editor.chain().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).addRowAfter().run();
  const table = editor.getJSON().content?.find((node) => node.type === "table");
  expect(table?.content).toHaveLength(3);
  expect(table?.content?.[0].content?.[0].type).toBe("tableHeader");
});

describe("mentions", () => {
  const ann = { id: "1", display_name: "Ann" };
  const annLee = { id: "2", display_name: "Ann Lee" };

  it("are suggested while typing @, but not inside an email address", () => {
    expect(mentionQueryAt("Hi @an", 6)).toEqual({ start: 3, text: "an" });
    expect(mentionQueryAt("Hi @an", 2)).toBeNull();
    expect(mentionQueryAt("me@example", 10)).toBeNull();
    expect(matchingPeople([ann, annLee], "ann l")).toEqual([annLee]);
    expect(matchingPeople([ann, annLee], "le")).toEqual([annLee]);
    expect(insertMention("Hi @an there", 6, { start: 3, text: "an" }, "Ann Lee")).toEqual({
      body: "Hi @Ann Lee there",
      cursor: 12,
    });
  });

  it("only count people who were picked and are still in the text", () => {
    expect(mentionedIds("Hi @Ann Lee", [ann, annLee])).toEqual(["2"]);
    expect(mentionedIds("Hi @Ann and @Ann Lee", [ann, annLee])).toEqual(["1", "2"]);
    expect(mentionedIds("Hi @Annette", [ann])).toEqual([]);
    expect(mentionedIds("Hi @Ann", [])).toEqual([]);
  });

  it("are highlighted, including names with special characters", () => {
    const odd = { id: "3", display_name: "A.B (x)" };
    expect(splitMentions("Hi @A.B (x)!", [odd])).toEqual([
      { text: "Hi ", mention: false },
      { text: "@A.B (x)", mention: true },
      { text: "!", mention: false },
    ]);
  });
});

describe("the page tree", () => {
  const page = (id: string, parent: string | null, position: number): DocPageSummary => ({
    id,
    parent_page_id: parent,
    position,
    title: id,
    version: 1,
  });
  const pages = [page("b", null, 1), page("a2", "a", 1), page("a1x", "a1", 0), page("a", null, 0), page("a1", "a", 0)];

  it("keeps the order and the levels", () => {
    expect(flattenPages(pages).map((node) => [node.page.id, node.depth])).toEqual([
      ["a", 0],
      ["a1", 1],
      ["a1x", 2],
      ["a2", 1],
      ["b", 0],
    ]);
    expect(childPages(pages, "a").map((item) => item.id)).toEqual(["a1", "a2"]);
  });

  it("finds what is below and above a page", () => {
    expect([...subtreeIds(pages, "a")].sort()).toEqual(["a", "a1", "a1x", "a2"]);
    expect([...subtreeIds(pages, "b")]).toEqual(["b"]);
    expect(ancestorIds(pages, "a1x")).toEqual(["a1", "a"]);
  });
});
