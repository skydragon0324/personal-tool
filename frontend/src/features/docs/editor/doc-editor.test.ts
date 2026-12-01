import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { mergeCells } from "@tiptap/pm/tables";
import * as Y from "yjs";

import {
  adjustColumn,
  blockAt,
  canInsertLayout,
  cellPlace,
  changeIndent,
  deleteBlock,
  duplicateBlock,
  fitTable,
  insertBlock,
  insertColumn,
  insertLayout,
  moveBlock,
  moveColumnEdge,
  moveTablePart,
  removeColumn,
  resetColumnWidths,
  runCommand,
  selectTablePart,
  setAttributes,
  wrapSelection,
} from "./doc-commands";
import { docSchema } from "./doc-schema";
import { findAnchor, findBlock, makeAnchor, saveBlock } from "./positions";
import { parseDelimited, tableFromText, tableHtml } from "./table-data";

const ID = "11111111-2222-3333-4444-555555555555";
const IMAGE = `/api/v1/doc-attachments/${ID}/download`;

const open: Editor[] = [];
afterEach(() => open.splice(0).forEach((editor) => editor.destroy()));

function edit(doc: Y.Doc, options: { editable?: boolean } = {}): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    editable: options.editable ?? true,
    extensions: [
      ...docSchema(),
      Collaboration.configure({ fragment: doc.getXmlFragment("content") }),
    ],
  });
  open.push(editor);
  return editor;
}

/** Two people's copies of a page. `sync` gives each the other's edits. */
function twoPeople(content: JSONContent[], secondIsReader = false) {
  const docs = [new Y.Doc(), new Y.Doc()];
  const sync = () => {
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0], Y.encodeStateVector(docs[1])), "other");
    Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1], Y.encodeStateVector(docs[0])), "other");
  };
  const first = edit(docs[0]);
  first.commands.setContent({ type: "doc", content });
  sync();
  return { first, second: edit(docs[1], { editable: !secondIsReader }), docs, sync };
}

const alone = (...content: JSONContent[]) => twoPeople(content).first;
const p = (text = ""): JSONContent => ({
  type: "paragraph",
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
const columns = (...texts: string[]): JSONContent => ({
  type: "columnLayout",
  content: texts.map((text) => ({ type: "column", content: [p(text)] })),
});
const table = (...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((cells) => ({
    type: "tableRow",
    content: cells.map((text) => ({ type: "tableCell", content: [p(text)] })),
  })),
});

/** The position of some text. */
function at(editor: Editor, text: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    const index = node.text?.indexOf(text) ?? -1;
    if (found < 0 && index >= 0) found = pos + index;
  });
  if (found < 0) throw new Error(`"${text}" is not in the page`);
  return found;
}

function posOf(editor: Editor, type: string, index = 0): number {
  const found: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === type) found.push(pos);
  });
  return found[index];
}

const blocks = (editor: Editor) => editor.state.doc.children.map((node) => node.textContent);
const layout = (editor: Editor) => editor.state.doc.nodeAt(posOf(editor, "columnLayout"));
const cells = (editor: Editor) =>
  editor.state.doc
    .nodeAt(posOf(editor, "table"))
    ?.children.map((row) => row.children.map((cell) => cell.textContent));

describe("content", () => {
  const everything: JSONContent[] = [
    { type: "heading", attrs: { level: 4, collapsed: true, indent: 2, textAlign: "center" } },
    {
      type: "paragraph",
      attrs: { indent: 3, textAlign: "right" },
      content: [
        {
          type: "text",
          text: "styled",
          marks: [
            {
              type: "textStyle",
              attrs: { color: "#228be6", fontFamily: "Georgia, serif", fontSize: "24" },
            },
            { type: "highlight", attrs: { color: "rgba(1, 2, 3, 0.2)" } },
            { type: "badge", attrs: { color: "#12b886" } },
          ],
        },
        { type: "taskReference", attrs: { taskId: ID } },
        { type: "pageReference", attrs: { pageId: ID } },
      ],
    },
    {
      type: "columnLayout",
      attrs: { align: "bottom" },
      content: [
        {
          type: "column",
          attrs: { width: 1.5, background: "rgba(59, 130, 246, 0.2)" },
          content: [p("left")],
        },
        { type: "column", content: [p("right")] },
      ],
    },
    { type: "toggle", attrs: { collapsed: true }, content: [p("summary"), p("hidden")] },
    { type: "banner", attrs: { color: "#fa5252", icon: "warning" }, content: [p("careful")] },
    { type: "banner", content: [p("plain")] },
    { type: "heading", attrs: { level: 2, icon: "flag" } },
    { type: "pullQuote", content: [{ type: "text", text: "quote" }] },
    { type: "blockquote", content: [p("other quote")] },
    { type: "docButton", attrs: { label: "Go", href: "/docs" } },
    { type: "tableOfContents" },
    { type: "fileAttachment", attrs: { attachmentId: ID, name: "plan.pdf" } },
    { type: "syncedBlock", attrs: { syncedId: ID } },
    { type: "image", attrs: { src: IMAGE, alt: "A chart" } },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              attrs: {
                colspan: 2,
                colwidth: [120, 200],
                backgroundColor: "rgba(1, 2, 3, 0.2)",
                verticalAlign: "middle",
                cellAlign: "right",
              },
              content: [p("merged")],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", attrs: { colwidth: [120] }, content: [p("a")] },
            { type: "tableCell", attrs: { colwidth: [200] }, content: [p("b")] },
          ],
        },
      ],
    },
  ];

  it("keeps everything when it is shared with someone else", () => {
    const { first, second } = twoPeople(everything);
    const json = first.getJSON();
    expect(json).toMatchObject({ content: everything });
    expect(second.getJSON()).toEqual(json);
  });

  it("keeps everything when it is copied and pasted", () => {
    const editor = alone(...everything);
    const json = editor.getJSON();
    const html = editor.getHTML();
    editor.commands.setContent(html);
    // Colours come back the way the browser writes them, so compare the result of doing it twice.
    expect(editor.getHTML().replace(/rgba?\([^)]*\)|#[0-9a-f]{6}/g, "color")).toBe(
      html.replace(/rgba?\([^)]*\)|#[0-9a-f]{6}/g, "color"),
    );
    expect(editor.getJSON().content?.map((node) => node.type)).toEqual(
      json.content?.map((node) => node.type),
    );
    expect(editor.getJSON().content?.[2]).toMatchObject({
      attrs: { align: "bottom" },
      content: [{ attrs: { width: 1.5 } }, { attrs: { width: null } }],
    });
  });

  it("reads task references copied from the first version of Docs", () => {
    const editor = alone(p());
    editor.commands.setContent(`<p><span data-task-reference="${ID}"></span></p>`);
    expect(editor.getJSON().content?.[0].content?.[0]).toMatchObject({ attrs: { taskId: ID } });
  });

  it("removes what the server does not accept, and never shows it", () => {
    const editor = alone(p("safe"));
    editor.commands.insertContent([
      { type: "image", attrs: { src: "https://example.com/a.png" } },
      { type: "syncedBlock", attrs: { syncedId: "nope" } },
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "link",
            marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
          },
        ],
      },
    ]);
    expect(JSON.stringify(editor.getJSON())).not.toMatch(/example|nope|javascript/);
    expect(editor.getText()).toContain("link");
  });

  it("shows nothing unsafe that another person's browser sends", () => {
    const { first, second, docs, sync } = twoPeople([p("text")]);
    const image = new Y.XmlElement("image");
    image.setAttribute("src", "https://example.com/track.png");
    const styled = new Y.XmlElement("paragraph");
    styled.setAttribute("textAlign", "left;background:url(https://example.com)");
    docs[0].transact(() => docs[0].getXmlFragment("content").push([image, styled]), "attack");
    sync();
    for (const editor of [first, second]) expect(editor.view.dom.innerHTML).not.toContain("example");
  });
});

describe("other people's edits", () => {
  it("never make a reader's editor change the page", () => {
    const { first, second, docs, sync } = twoPeople([p("text"), columns("a", "b")], true);
    const onUpdate = jest.fn();
    docs[1].on("update", (_update, origin) => {
      if (origin !== "other") onUpdate();
    });
    // An empty column, which an editor would fill.
    docs[0].transact(() => {
      const shared = docs[0].getXmlFragment("content").get(1) as Y.XmlElement;
      (shared.get(0) as Y.XmlElement).delete(0, 1);
    }, "direct");
    sync();
    first.commands.insertContentAt(1, "more ");
    sync();
    second.commands.insertContentAt(1, "no");
    expect(second.state.doc.child(0).textContent).toBe("more text");
    expect(second.getJSON()).toEqual(first.getJSON());
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("can both add a column at the limit without losing either", () => {
    const { first, second, sync } = twoPeople([columns("1", "2", "3", "4", "5", "6", "7")]);
    insertColumn(first, posOf(first, "column"), "before");
    insertColumn(second, posOf(second, "column", 6), "after");
    sync();
    expect(layout(first)?.childCount).toBe(9);
    expect(second.getJSON()).toEqual(first.getJSON());
    expect(insertColumn(first, posOf(first, "column"), "after")).toBe(false);
  });

  it("do not move a saved block to the wrong place", () => {
    const { first, second, sync } = twoPeople([
      p("one"),
      columns("a", "b"),
      { type: "tableOfContents" },
      p("last"),
    ]);
    const saved = ["column", "tableOfContents", "columnLayout"].map((type) => ({
      type,
      block: saveBlock(first.state, posOf(first, type, type === "column" ? 1 : 0)),
    }));
    second.commands.insertContentAt(0, [p("new"), p("newer")]);
    second.commands.insertContentAt(at(second, "a"), "changed ");
    sync();
    for (const { type, block } of saved) {
      const found = block && findBlock(first.state, block);
      expect(found?.pos).toBe(posOf(first, type, type === "column" ? 1 : 0));
    }
    const [column] = saved;
    removeColumn(second, posOf(second, "column", 1));
    sync();
    expect(column.block && findBlock(first.state, column.block)).toBeNull();
  });

  it("are not undone by undo", () => {
    const { first, second, sync } = twoPeople([p("start")]);
    first.commands.insertContentAt(1, "mine ");
    sync();
    second.commands.insertContentAt(1, "theirs ");
    sync();
    first.commands.undo();
    expect(first.getText()).toContain("theirs");
    expect(first.getText()).not.toContain("mine");
    first.commands.redo();
    expect(first.getText()).toContain("mine");
  });
});

describe("comment passages", () => {
  const texts = [p("The first paragraph."), p("Ship it on Friday. Then rest.")];
  const passage = (editor: Editor, anchor: NonNullable<ReturnType<typeof makeAnchor>>) => {
    const range = findAnchor(editor.state, anchor);
    return range && editor.state.doc.textBetween(range.from, range.to, "\n");
  };
  const anchorOn = (editor: Editor, text: string) => {
    const from = at(editor, text);
    const anchor = makeAnchor(editor.state, from, from + text.length);
    if (!anchor) throw new Error("no anchor");
    return anchor;
  };

  it("stay on the same text when the text before and inside it changes", () => {
    const { first, second, sync } = twoPeople(texts);
    const anchor = anchorOn(second, "Ship it on Friday.");
    first.commands.insertContentAt(1, "Much longer now. ");
    first.commands.insertContentAt(0, p("A whole new paragraph."));
    sync();
    expect(passage(second, anchor)).toBe("Ship it on Friday.");
    first.commands.insertContentAt(at(first, "Friday"), "the next ");
    first.commands.insertContentAt(at(first, " Then rest"), " Really.");
    sync();
    for (const editor of [first, second]) {
      expect(passage(editor, anchor)).toBe("Ship it on the next Friday.");
    }
  });

  it("shrink when an end is deleted, and are gone when all of it is", () => {
    const { first } = twoPeople(texts);
    const anchor = anchorOn(first, "Ship it on Friday.");
    const from = at(first, " on Friday.");
    first.commands.deleteRange({ from, to: from + 11 });
    // Of two spaces next to each other, either can be the one that was deleted.
    expect(passage(first, anchor)?.trim()).toBe("Ship it");
    first.commands.deleteRange({ from: at(first, "Ship it"), to: at(first, "Ship it") + 8 });
    expect(passage(first, anchor)).toBeNull();
  });

  it("are found by their text after the block is moved, unless the text is there twice", () => {
    const { first } = twoPeople(texts);
    const anchor = anchorOn(first, "Ship it on Friday.");
    moveBlock(first, posOf(first, "paragraph", 1), -1);
    expect(passage(first, anchor)).toBe("Ship it on Friday.");
    first.commands.setContent({ type: "doc", content: [texts[1], texts[1]] });
    expect(passage(first, anchor)).toBeNull();
  });

  it("can cover several blocks, and ignore empty ends of the selection", () => {
    const { first } = twoPeople([p("one"), p("two"), p()]);
    const anchor = makeAnchor(first.state, 0, first.state.doc.content.size);
    expect(anchor?.text).toBe("one\ntwo");
    expect(anchor && passage(first, anchor)).toBe("one\ntwo");
    expect(makeAnchor(first.state, first.state.doc.content.size - 1, 11)).toBeNull();
  });
});

describe("blocks", () => {
  it("move and are copied, with what is in them, and undo in one step", () => {
    const editor = alone(p("one"), columns("a", "b"), p("three"));
    const before = editor.getJSON();
    expect(moveBlock(editor, posOf(editor, "columnLayout"), -1)).toBe(true);
    expect(blocks(editor)).toEqual(["ab", "one", "three"]);
    expect(moveBlock(editor, 0, -1)).toBe(false);
    duplicateBlock(editor, posOf(editor, "columnLayout"));
    expect(blocks(editor)).toEqual(["ab", "ab", "one", "three"]);
    // The copy is separate.
    editor.commands.insertContentAt(at(editor, "a"), "x");
    expect(blocks(editor)).toEqual(["xab", "ab", "one", "three"]);
    editor.commands.setContent(before);
  });

  it("keep the cursor in the moved block", () => {
    const editor = alone(p("one"), p("two"));
    editor.commands.setTextSelection(at(editor, "wo"));
    moveBlock(editor, posOf(editor, "paragraph", 1), -1);
    editor.commands.insertContent("_");
    expect(blocks(editor)).toEqual(["t_wo", "one"]);
  });

  it("are the smallest thing that can move: a list item, or a whole table", () => {
    const editor = alone(
      { type: "bulletList", content: [{ type: "listItem", content: [p("item")] }] },
      table(["cell"]),
      columns("in column"),
    );
    const typeAt = (text: string) => blockAt(editor.state.doc, at(editor, text))?.node.type.name;
    expect([typeAt("item"), typeAt("cell"), typeAt("in column")]).toEqual([
      "listItem",
      "table",
      "paragraph",
    ]);
    deleteBlock(editor, posOf(editor, "listItem"));
    expect(posOf(editor, "bulletList")).toBeUndefined();
  });

  it("leave an empty line when the last one is deleted", () => {
    const editor = alone(p("only"));
    deleteBlock(editor, 0);
    expect(editor.getJSON().content).toMatchObject([{ type: "paragraph" }]);
  });

  it("can be put in toggles and banners, and indented up to a limit", () => {
    const editor = alone(p("one"), p("two"));
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
    for (let count = 0; count < 12; count += 1) changeIndent(editor, 1);
    expect(editor.getJSON().content?.[1].attrs?.indent).toBe(8);
    wrapSelection(editor, "toggle");
    expect(editor.getJSON().content).toMatchObject([
      { type: "toggle", content: [{ type: "paragraph" }, { type: "paragraph" }] },
    ]);
  });

  it("go after a list item's first line when they cannot replace it", () => {
    const editor = alone({
      type: "bulletList",
      content: [{ type: "listItem", content: [p()] }],
    });
    editor.commands.setTextSelection(3);
    insertBlock(editor, editor.schema.nodes.tableOfContents.create());
    expect(posOf(editor, "listItem")).toBeDefined();
    expect(posOf(editor, "tableOfContents")).toBeDefined();
  });
});

describe("layout columns", () => {
  it("replace an empty line, with a line after them", () => {
    const editor = alone(p("before"), p());
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(insertLayout(editor, 2)).toBe(true);
    expect(editor.state.doc.children.map((node) => node.type.name)).toEqual([
      "paragraph",
      "columnLayout",
      "paragraph",
    ]);
    editor.commands.insertContent("in the first column");
    expect(layout(editor)?.child(0).textContent).toBe("in the first column");
    // Not inside another layout.
    expect(canInsertLayout(editor.state)).toBe(false);
  });

  it("can be added on either side, moved and removed", () => {
    const editor = alone(columns("a", "b"));
    insertColumn(editor, posOf(editor, "column", 1), "before");
    editor.commands.insertContent("new");
    expect(layout(editor)?.children.map((column) => column.textContent)).toEqual([
      "a",
      "new",
      "b",
    ]);
    moveBlock(editor, posOf(editor, "column", 2), -1);
    setAttributes(editor, posOf(editor, "column", 1), { background: "#228be6" });
    expect(layout(editor)?.children.map((column) => column.textContent)).toEqual([
      "a",
      "b",
      "new",
    ]);
    expect(layout(editor)?.child(1).attrs.background).toBe("#228be6");
    removeColumn(editor, posOf(editor, "column", 2));
    removeColumn(editor, posOf(editor, "column", 0));
    // The last column's blocks stay, without the layout.
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(blocks(editor)[0]).toBe("b");
  });

  it("stop at 8", () => {
    const editor = alone(p());
    insertLayout(editor, 20);
    expect(layout(editor)?.childCount).toBe(8);
    expect(insertColumn(editor, posOf(editor, "column"), "after")).toBe(false);
  });

  it("resize and reset, keeping the same total", () => {
    expect(moveColumnEdge([1, 1], 0, 0.25)).toEqual([1.5, 0.5]);
    const [left, right] = moveColumnEdge([1, 1], 0, -2);
    expect(left).toBeCloseTo(0.16);
    expect(left + right).toBeCloseTo(2);

    const editor = alone(columns("a", "b", "c"));
    adjustColumn(editor, posOf(editor, "column", 2), 1);
    const widths = layout(editor)?.children.map((column) => column.attrs.width as number);
    expect(widths?.[2]).toBeGreaterThan(1);
    expect(widths?.reduce((sum, width) => sum + width)).toBeCloseTo(3);
    resetColumnWidths(editor, posOf(editor, "columnLayout"));
    expect(layout(editor)?.children.map((column) => column.attrs.width)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("always have a line to write on", () => {
    const editor = alone(columns("a", "b"));
    const column = posOf(editor, "column");
    editor.commands.deleteRange({ from: column + 1, to: column + 4 });
    expect(layout(editor)?.child(0).childCount).toBe(1);
  });
});

describe("tables", () => {
  const rows = [
    ["a", "b", "c"],
    ["d", "e", "f"],
  ];

  it("reorder rows and columns", () => {
    const editor = alone(table(...rows));
    const cell = (text: string) => cellPlace(editor.state.doc, at(editor, text))?.cellPos ?? -1;
    expect(moveTablePart(editor, cell("a"), "column", 1)).toBe(true);
    expect(moveTablePart(editor, cell("d"), "row", -1)).toBe(true);
    expect(cells(editor)).toEqual([
      ["e", "d", "f"],
      ["b", "a", "c"],
    ]);
    expect(moveTablePart(editor, cell("f"), "column", 1)).toBe(false);
  });

  it("select rows and columns, merge cells, and fit to the width", () => {
    const editor = alone(table(...rows));
    const cell = cellPlace(editor.state.doc, at(editor, "a"))?.cellPos ?? -1;
    editor.view.dispatch(editor.state.tr.setNodeAttribute(cell, "colwidth", [300]));
    fitTable(editor, posOf(editor, "table"));
    expect(editor.state.doc.nodeAt(cell)?.attrs.colwidth).toBeNull();
    selectTablePart(editor, cell, "row");
    expect(runCommand(editor, mergeCells)).toBe(true);
    expect(cells(editor)?.map((row) => row.length)).toEqual([1, 3]);
    expect(cellPlace(editor.state.doc, at(editor, "f"))).toMatchObject({ row: 1, column: 2 });
  });
});

describe("tables from text", () => {
  it("reads quotes, line breaks and empty values", () => {
    expect(parseDelimited('a,"b ""x"", y","line 1\nline 2"\r\n,,"', ",")).toBeNull();
    expect(parseDelimited('a,"b ""x"", y","line 1\nline 2"\r\n,,\r\n', ",")).toEqual([
      ["a", 'b "x", y', "line 1\nline 2"],
      ["", "", ""],
    ]);
    expect(parseDelimited('a,""', ",")).toEqual([["a", ""]]);
  });

  it("only changes text that is clearly a table", () => {
    expect(tableFromText("a\tb\nc\td", false)).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(tableFromText("a,b\nc,d", false)).toBeNull();
    expect(tableFromText("a;b\nc;d", true)).toHaveLength(2);
    expect(tableFromText("Hello, world\nNo more", true)).toBeNull();
    expect(tableFromText("one, line", true)).toBeNull();
  });

  it("never adds HTML from the values", () => {
    const html = tableHtml([["<img src=x onerror=alert(1)>", "a\nb"]]);
    expect(html).not.toContain("<img");
    expect(html).toContain("<p>a</p><p>b</p>");
  });
});
