import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import * as Y from "yjs";

import { isCollapsed, outline, reveal, toggleCollapsed } from "./collapse";
import { docBehavior, NO_HANDLERS, type EditorHandlers } from "./doc-behavior";
import { docSchema } from "./doc-schema";
import { passageRange, placedThreads, setPassages } from "./passages";
import { makeAnchor } from "./positions";
import { closeSlashMenu, openSlashMenu, slashQuery, takeSlashQuery } from "./slash";

const open: Editor[] = [];
afterEach(() => {
  open.splice(0).forEach((editor) => editor.destroy());
  document.body.innerHTML = "";
});

function edit(
  doc: Y.Doc,
  { editable = true, ...handlers }: Partial<EditorHandlers> & { editable?: boolean } = {},
): Editor {
  const editor = new Editor({
    element: document.body.appendChild(document.createElement("div")),
    editable,
    extensions: [
      ...docSchema(),
      ...docBehavior({ current: { ...NO_HANDLERS, ...handlers } }),
      Collaboration.configure({ fragment: doc.getXmlFragment("content") }),
    ],
  });
  open.push(editor);
  return editor;
}

const p = (text = ""): JSONContent => ({
  type: "paragraph",
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
const h = (level: number, text: string, collapsed: true | null = null): JSONContent => ({
  type: "heading",
  attrs: { level, collapsed },
  content: [{ type: "text", text }],
});

function start(content: JSONContent[], options?: Parameters<typeof edit>[1]): Editor {
  const editor = edit(new Y.Doc(), options);
  editor.commands.setContent({ type: "doc", content });
  return editor;
}

function press(editor: Editor, key: string, options: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  editor.view.dom.dispatchEvent(event);
  return event;
}

const shown = (editor: Editor) =>
  Array.from(editor.view.dom.children)
    .filter((block) => !block.classList.contains("doc-hidden"))
    .map((block) => block.textContent?.replace("›", ""));

describe("closing headings and toggles", () => {
  const page = [
    p("intro"),
    h(1, "A"),
    p("a"),
    h(2, "A1"),
    p("a1"),
    h(1, "B"),
    { type: "toggle", content: [p("summary"), p("detail")] },
  ];

  it("hides everything up to the next heading at the same level, for everyone", () => {
    const docs = [new Y.Doc(), new Y.Doc()];
    const editor = edit(docs[0]);
    editor.commands.setContent({ type: "doc", content: page });
    const [a] = outline(editor.state.doc);
    toggleCollapsed(editor, a.pos);
    expect(shown(editor)).toEqual(["intro", "A", "B", "summarydetail"]);
    expect(editor.getJSON().content?.[1].attrs?.collapsed).toBe(true);
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    expect(shown(edit(docs[1]))).toEqual(["intro", "A", "B", "summarydetail"]);
  });

  it("is only for themselves when a reader does it, and lasts while others edit", () => {
    const docs = [new Y.Doc(), new Y.Doc()];
    const author = edit(docs[0]);
    author.commands.setContent({ type: "doc", content: page });
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    const reader = edit(docs[1], { editable: false });
    toggleCollapsed(reader, outline(reader.state.doc)[0].pos);
    expect(shown(reader)).toEqual(["intro", "A", "B", "summarydetail"]);
    author.commands.insertContentAt(0, p("new line"));
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    expect(shown(reader)).toEqual(["new line", "intro", "A", "B", "summarydetail"]);
    expect(reader.getJSON()).toEqual(author.getJSON());
    expect(shown(author)).toHaveLength(8);
  });

  it("opens every closed block around a place, without changing the page", () => {
    const editor = start([
      h(1, "A", true),
      h(2, "A1", true),
      { type: "toggle", attrs: { collapsed: true }, content: [p("summary"), p("detail")] },
    ]);
    const before = editor.getJSON();
    let detail = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.text === "detail") detail = pos;
    });
    reveal(editor, detail);
    expect(shown(editor)).toEqual(["A", "A1", "summarydetail"]);
    expect(editor.view.dom.querySelector(".is-collapsed")).toBeNull();
    expect(editor.getJSON()).toEqual(before);
  });

  it("opens before a new line is added below", () => {
    const editor = start([h(1, "A", true), p("hidden")]);
    editor.commands.setTextSelection(2);
    press(editor, "Enter");
    expect(isCollapsed(editor.state, 0)).toBe(false);
    expect(shown(editor)).toHaveLength(3);
  });

  it("has a button that says whether it is open", () => {
    const editor = start([h(1, "A"), p("a")]);
    const button = () => editor.view.dom.querySelector<HTMLButtonElement>(".doc-collapse");
    expect(button()?.getAttribute("aria-expanded")).toBe("true");
    button()?.click();
    expect(button()?.getAttribute("aria-expanded")).toBe("false");
    expect(shown(editor)).toEqual(["A"]);
  });
});

describe("the / menu", () => {
  const type = (editor: Editor, text: string) => {
    for (const letter of text) {
      editor.view.dispatch(editor.state.tr.insertText(letter));
    }
  };

  it("opens at the start of a word, and follows what is typed", () => {
    const editor = start([p()]);
    type(editor, "/tab");
    expect(slashQuery(editor.state)).toMatchObject({ from: 1, to: 5, text: "tab" });
    takeSlashQuery(editor);
    expect(editor.getText()).toBe("");
    expect(slashQuery(editor.state)).toBeNull();
  });

  it("does not open in the middle of a word, in code, or when the cursor moves", () => {
    const editor = start([p("and")]);
    editor.commands.setTextSelection(4);
    type(editor, "/or");
    expect(slashQuery(editor.state)).toBeNull();
    editor.commands.setContent({ type: "doc", content: [p("x /old"), p()] });
    editor.commands.setTextSelection(7);
    expect(slashQuery(editor.state)).toBeNull();
    editor.commands.setContent({ type: "doc", content: [{ type: "codeBlock" }] });
    editor.commands.setTextSelection(1);
    type(editor, "/");
    expect(slashQuery(editor.state)).toBeNull();
  });

  it("stays closed after closing it, and removes the / from the + button", () => {
    const editor = start([p()]);
    type(editor, "/ta");
    closeSlashMenu(editor);
    type(editor, "b");
    expect(slashQuery(editor.state)).toBeNull();
    expect(editor.getText()).toBe("/tab");

    editor.commands.setContent({ type: "doc", content: [p("word")] });
    editor.commands.setTextSelection(5);
    openSlashMenu(editor);
    expect(editor.getText()).toBe("word /");
    closeSlashMenu(editor);
    expect(editor.getText()).toBe("word ");
  });

  it("gets the keys first", () => {
    const slashKey = jest.fn(() => true);
    const editor = start([p()], { slashKey });
    press(editor, "Enter");
    expect(slashKey).not.toHaveBeenCalled();
    type(editor, "/");
    press(editor, "Enter");
    expect(slashKey).toHaveBeenCalledTimes(1);
    expect(editor.state.doc.childCount).toBe(2);
  });
});

describe("keys", () => {
  it("indent with Tab, but Escape and then Tab leaves the editor", () => {
    const editor = start([p("text")]);
    editor.commands.setTextSelection(2);
    expect(press(editor, "Tab").defaultPrevented).toBe(true);
    expect(editor.getJSON().content?.[0].attrs?.indent).toBe(1);
    press(editor, "Escape");
    expect(press(editor, "Tab").defaultPrevented).toBe(false);
    expect(editor.getJSON().content?.[0].attrs?.indent).toBe(1);
    press(editor, "Tab", { shiftKey: true });
    expect(editor.getJSON().content?.[0].attrs?.indent).toBeNull();
    // Nothing left to undo, so it goes back out of the editor.
    expect(press(editor, "Tab", { shiftKey: true }).defaultPrevented).toBe(false);
  });

  it("open the menus and comments", () => {
    const handlers = {
      openBlockMenu: jest.fn(() => true),
      focusToolbar: jest.fn(() => true),
      comment: jest.fn(() => true),
    };
    const editor = start([p("text")], handlers);
    press(editor, "/", { ctrlKey: true });
    press(editor, "F10", { altKey: true });
    press(editor, "m", { ctrlKey: true, altKey: true });
    Object.values(handlers).forEach((handler) => expect(handler).toHaveBeenCalledTimes(1));
  });
});

describe("pasting tables", () => {
  function paste(editor: Editor, text: string, html = "") {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    const data = {
      files: [],
      types: ["text/plain"],
      getData: (type: string) =>
        ({ "text/plain": text, "text/html": html })[type] ?? (type === "Text" ? text : ""),
    };
    Object.defineProperty(event, "clipboardData", { value: data });
    editor.view.dom.dispatchEvent(event);
  }
  const types = (editor: Editor) => editor.state.doc.children.map((node) => node.type.name);

  it("makes a table from CSV on an empty line, and from tabs anywhere", () => {
    const editor = start([p()]);
    editor.commands.setTextSelection(1);
    paste(editor, 'Name,Due\n"Plan, v2",Friday');
    expect(types(editor)).toContain("table");
    expect(editor.getText()).toContain("Plan, v2");

    const other = start([p("text ")]);
    other.commands.setTextSelection(6);
    paste(other, "a\tb\nc\td");
    expect(types(other)).toContain("table");
  });

  it("leaves ordinary text, code and real tables alone", () => {
    const editor = start([p("text ")]);
    editor.commands.setTextSelection(6);
    paste(editor, "one, two\nthree, four");
    expect(types(editor)).not.toContain("table");

    const code = start([{ type: "codeBlock" }]);
    code.commands.setTextSelection(1);
    paste(code, "a\tb\nc\td");
    expect(types(code)).toEqual(["codeBlock"]);
  });

  it("fills the cells of a table the cursor is in", () => {
    const cell = (text = "") => ({ type: "tableCell", content: [p(text)] });
    const editor = start([
      {
        type: "table",
        content: [
          { type: "tableRow", content: [cell(), cell("old")] },
          { type: "tableRow", content: [cell(), cell()] },
        ],
      },
    ]);
    editor.commands.setTextSelection(4);
    paste(editor, "1,2\n3,4");
    const table = editor.state.doc.child(0);
    expect(types(editor).filter((type) => type === "table")).toHaveLength(1);
    expect(table.children.map((row) => row.children.map((item) => item.textContent))).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });
});

describe("comment highlights", () => {
  it("count the open comments of each section, and say which section each one is in", () => {
    const openThread = jest.fn();
    const editor = edit(new Y.Doc(), { openThread });
    const heading = (text: string, icon: string | null = null) => ({
      type: "heading",
      attrs: { level: 2, icon },
      content: [{ type: "text", text }],
    });
    editor.commands.setContent({
      type: "doc",
      content: [
        p("intro"),
        heading("Milestones", "flag"),
        p("dates"),
        { type: "banner", attrs: { icon: "target" }, content: [heading("Goals"), p("one two")] },
      ],
    });
    const passage = (id: string, text: string, open = true) => {
      let from = -1;
      editor.state.doc.descendants((node, pos) => {
        const index = node.text?.indexOf(text) ?? -1;
        if (index >= 0) from = pos + index;
      });
      const anchor = makeAnchor(editor.state, from, from + text.length);
      if (!anchor) throw new Error(`no anchor for ${text}`);
      return { id, anchor, active: false, open };
    };
    const before = editor.getJSON();
    setPassages(editor, [
      passage("second", "two"),
      passage("first", "one"),
      passage("resolved", "one", false),
      passage("dates", "dates"),
      passage("intro", "intro"),
    ]);

    const counts = editor.view.dom.querySelectorAll<HTMLButtonElement>(".doc-comment-count");
    expect([...counts].map((count) => [count.textContent, count.ariaLabel])).toHaveLength(1);
    expect(counts[0]).toHaveTextContent("2");
    expect(counts[0]).toHaveAttribute("aria-label", "Comments (2)");
    expect(counts[0].parentElement).toHaveAttribute("data-icon", "target");
    counts[0].click();
    expect(openThread.mock.calls).toEqual([["first"]]);
    // They are not part of the page.
    expect(editor.getJSON()).toEqual(before);

    expect(JSON.parse(placedThreads(editor.state))).toEqual({
      first: { title: "Goals", icon: "target" },
      second: { title: "Goals", icon: "target" },
      resolved: { title: "Goals", icon: "target" },
      dates: { title: "Milestones", icon: "flag" },
      intro: null,
    });
    setPassages(editor, []);
    expect(editor.view.dom.querySelector(".doc-comment-count")).toBeNull();
  });

  it("follow everyone's edits, and the shortest one is opened by a click", async () => {
    const docs = [new Y.Doc(), new Y.Doc()];
    const openThread = jest.fn();
    const editor = edit(docs[0], { openThread });
    editor.commands.setContent({ type: "doc", content: [p("before"), p("a long passage here")] });
    const other = edit(docs[1]);
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    const long = makeAnchor(editor.state, 9, 28);
    const short = makeAnchor(editor.state, 11, 15);
    if (!long || !short) throw new Error("no anchors");
    setPassages(editor, [
      { id: "long", anchor: long, active: false, open: true },
      { id: "short", anchor: short, active: true, open: true },
    ]);
    const text = (id: string) => {
      const range = passageRange(editor.state, id);
      return range && editor.state.doc.textBetween(range.from, range.to);
    };
    expect([text("long"), text("short")]).toEqual(["a long passage here", "long"]);
    expect(editor.view.dom.querySelector(".doc-passage.is-active")?.textContent).toBe("long");

    other.commands.insertContentAt(1, "much more ");
    Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]));
    editor.commands.insertContentAt(1, "and more ");
    expect([text("long"), text("short")]).toEqual(["a long passage here", "long"]);

    const range = passageRange(editor.state, "short");
    if (!range) throw new Error("no range");
    editor.view.someProp("handleClick", (handle) => {
      handle(editor.view, range.from + 1, new MouseEvent("click"));
    });
    expect(openThread.mock.calls).toEqual([["short"]]);

    // Edits within half a second of each other are undone together.
    await new Promise((resolve) => setTimeout(resolve, 600));
    editor.commands.deleteRange(range);
    expect(Object.keys(JSON.parse(placedThreads(editor.state)))).toEqual(["long"]);
    editor.commands.undo();
    expect(Object.keys(JSON.parse(placedThreads(editor.state)))).toEqual(["long", "short"]);
  });
});
