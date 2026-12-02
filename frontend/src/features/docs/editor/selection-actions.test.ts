import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import * as Y from "yjs";

import { docSchema } from "./doc-schema";
import { textStyles } from "./menus";
import {
  insertReference,
  replaceWithReference,
  saveSelection,
  selectionAsPage,
} from "./selection-actions";

const ID = "11111111-2222-3333-4444-555555555555";
const TASK = { type: "taskReference", attrs: { taskId: ID } };
const PAGE = { type: "pageReference", attrs: { pageId: ID } };

const open: Editor[] = [];
afterEach(() => open.splice(0).forEach((editor) => editor.destroy()));

function edit(doc: Y.Doc): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...docSchema(),
      Collaboration.configure({ fragment: doc.getXmlFragment("content") }),
    ],
  });
  open.push(editor);
  return editor;
}

function start(...content: JSONContent[]) {
  const doc = new Y.Doc();
  const editor = edit(doc);
  editor.commands.setContent({ type: "doc", content });
  return { doc, editor };
}

const p = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const list = (...texts: string[]): JSONContent => ({
  type: "bulletList",
  content: texts.map((text) => ({ type: "listItem", content: [p(text)] })),
});

function select(editor: Editor, from: string, to = from) {
  let start = -1;
  let end = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.text?.includes(from) && start < 0) start = pos + node.text.indexOf(from);
    if (node.text?.includes(to)) end = pos + node.text.indexOf(to) + to.length;
  });
  editor.commands.setTextSelection({ from: start, to: end });
}

function saved(editor: Editor) {
  const selection = saveSelection(editor);
  if (!selection) throw new Error("nothing is selected");
  return selection;
}

describe("a link to a new task", () => {
  it("goes right after the text, even after the cursor and other text have moved", () => {
    const { doc, editor } = start(p("Buy paper today"), p("End"));
    select(editor, "Buy paper");
    const selection = saved(editor);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    const otherDoc = new Y.Doc();
    Y.applyUpdate(otherDoc, Y.encodeStateAsUpdate(doc));
    edit(otherDoc).commands.insertContentAt(0, p("Someone else's line"));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(otherDoc));

    insertReference(editor, TASK, selection);
    expect(editor.getJSON().content?.[1].content).toMatchObject([
      { text: "Buy paper " },
      TASK,
      { text: "  today" },
    ]);
  });

  it("gets its own line if the text has changed, and after code", () => {
    const { editor } = start(p("Buy paper today"), {
      type: "codeBlock",
      content: [{ type: "text", text: "npm ci" }],
    });
    select(editor, "Buy paper");
    const selection = saved(editor);
    editor.commands.insertContentAt(5, "more ");
    insertReference(editor, TASK, selection);
    select(editor, "npm");
    insertReference(editor, TASK, saved(editor));
    const content = editor.getJSON().content ?? [];
    expect(content.map((node) => node.type)).toEqual([
      "paragraph",
      "paragraph",
      "codeBlock",
      "paragraph",
    ]);
    expect(content[1].content).toMatchObject([TASK]);
    expect(content[2].content).toMatchObject([{ text: "npm ci" }]);
  });

  it("needs some text", () => {
    const { editor } = start(p("Text"));
    editor.commands.setTextSelection(2);
    expect(saveSelection(editor)).toBeNull();
  });
});

describe("a subpage from the selection", () => {
  it("keeps the formatting, and needs no partial blocks", () => {
    const { editor } = start(p("one two three"), p("four"), list("a", "b", "c"));
    select(editor, "two three", "fo");
    expect(selectionAsPage(editor)).toMatchObject({
      content: [p("two three"), p("fo")],
    });
    select(editor, "b", "c");
    expect(selectionAsPage(editor)).toMatchObject({ content: [list("b", "c")] });
    editor.commands.toggleBold();
    select(editor, "two");
    editor.commands.toggleBold();
    expect(selectionAsPage(editor)).toMatchObject({
      content: [{ content: [{ text: "two", marks: [{ type: "bold" }] }] }],
    });
  });

  it("always makes a page, even from part of a table", () => {
    const cell = (text: string) => ({ type: "tableCell", content: [p(text)] });
    const { editor } = start({
      type: "table",
      content: [{ type: "tableRow", content: [cell("a"), cell("b")] }],
    });
    select(editor, "a", "b");
    const page = selectionAsPage(editor);
    expect(() => editor.schema.nodeFromJSON(page).check()).not.toThrow();
    expect(editor.schema.nodeFromJSON(page).textContent).toBe("ab");
  });

  it("replaces the text with a link, in one or several blocks", () => {
    const { editor } = start(p("before middle after"), p("first line"), p("last line"));
    select(editor, "middle");
    replaceWithReference(editor, PAGE, saved(editor));
    expect(editor.getJSON().content?.[0].content).toMatchObject([
      { text: "before " },
      PAGE,
      { text: " after" },
    ]);
    select(editor, "line", "last");
    replaceWithReference(editor, PAGE, saved(editor));
    expect(editor.getJSON().content?.[1].content).toMatchObject([
      { text: "first " },
      PAGE,
      { text: " line" },
    ]);
  });

  it("never removes text that someone changed in the meantime", () => {
    const { editor } = start(p("first"), p("last"));
    select(editor, "first", "last");
    const selection = saved(editor);
    editor.commands.insertContentAt(3, "XX");
    replaceWithReference(editor, PAGE, selection);
    expect(editor.getText()).toContain("fiXXrst");
    expect(editor.getText()).toContain("last");
    expect(JSON.stringify(editor.getJSON())).toContain("pageReference");
  });
});

describe("turning text into something else", () => {
  it.each([
    ["heading4", "heading"],
    ["bulletList", "bulletList"],
    ["orderedList", "orderedList"],
    ["taskList", "taskList"],
    ["toggle", "toggle"],
    ["blockquote", "blockquote"],
    ["pullQuote", "pullQuote"],
    ["banner", "banner"],
    ["codeBlock", "codeBlock"],
  ])("makes %s from a line, and keeps its text", (id, type) => {
    const { editor } = start(p("text"));
    editor.commands.setTextSelection(2);
    textStyles(editor)
      .find((style) => style.id === id)
      ?.run();
    expect(editor.getJSON().content?.[0].type).toBe(type);
    expect(editor.getText().trim()).toContain("text");
    expect(textStyles(editor).find((style) => style.id === id)?.isActive).toBe(true);
  });

  it("goes back to plain text from inside a list", () => {
    const { editor } = start(list("text"));
    select(editor, "text");
    textStyles(editor)[0].run();
    expect(editor.getJSON().content?.[0]).toMatchObject({ type: "paragraph" });
  });
});
