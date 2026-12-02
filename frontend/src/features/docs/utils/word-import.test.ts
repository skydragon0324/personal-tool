import { readFileSync } from "fs";
import { join } from "path";

import type { MsDocBlock } from "@file-viewer/doc";

import { readImport } from "./doc-import";
import { docBlocksToHtml } from "./word-import";
import { readListKinds } from "./word-lists";

// Saved by Microsoft Word. The password of the locked files is "test-only".
const bytes = (name: string) => new Uint8Array(readFileSync(join(__dirname, "test-files", name)));

const UPLOADED = "/api/v1/doc-attachments/11111111-2222-3333-4444-555555555555/download";
const upload = jest.fn<Promise<string>, [File]>(() => Promise.resolve(UPLOADED));
const read = (name: string, content: Uint8Array | string = bytes(name)) =>
  readImport(new File([content as BlobPart], name), upload);

interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string }[];
  text?: string;
  content?: DocNode[];
}

/** A block as text, such as "h1 Goals" and "bulletList(listItem(First))". */
function outline(node: DocNode): string {
  const children = (node.content ?? []).map(outline);
  switch (node.type) {
    case "text":
      return (node.marks ?? []).reduce((text, mark) => `${mark.type}<${text}>`, node.text ?? "");
    case "hardBreak":
      return "|";
    case "paragraph":
      return children.join("");
    case "heading":
      return `h${node.attrs?.level} ${children.join("")}`;
    case "taskItem":
      return `${node.attrs?.checked ? "[x]" : "[ ]"} ${children.join(" ")}`;
    case "tableCell":
      return `${children.join(" ")}:${node.attrs?.colspan}x${node.attrs?.rowspan}`;
    default:
      return `${node.type}(${children.join(", ")})`;
  }
}

beforeEach(() => upload.mockClear());

describe.each(["sample.docx", "sample.doc"])("%s", (name) => {
  it("becomes a page with its formatting", async () => {
    const page = await read(name);
    expect(page).toMatchObject({ title: "Launch plan", imagesLeftOut: 0 });
    const found = ((page.content as unknown as DocNode).content ?? []).map(outline).filter(Boolean);
    expect(found[0]).toBe(
      "Intro with bold<bold>, italic<italic>, underline<underlined> and strike<struck> text. link<A link>",
    );
    expect(found.slice(2, 13)).toEqual([
      "h1 Goals",
      "bulletList(listItem(First bullet), listItem(Nested bullet), listItem(Second bullet))",
      "h2 Steps",
      "orderedList(listItem(Step one), listItem(Step two))",
      "Between",
      "bulletList(listItem(Styled bullet))",
      "orderedList(listItem(Styled number))",
      "h1 Table",
      "table(tableRow(down:1x2, r1c2:1x1, r1c3:1x1), tableRow(r2c2:1x1, r2c3:1x1), tableRow(r3c1:1x1, across:2x1))",
      "Centred",
      "image()",
    ]);
    // Russian, Chinese, an accent and curly quotes
    expect(found[1]).toBe(`${String.fromCharCode(1055, 1088, 1080, 1074, 1077, 1090)} 你好 é “q”`);
    expect(found).toEqual(
      expect.arrayContaining([
        "Line one|line two",
        "taskList([x] Checked item, [ ] Open item)",
        "<script>alert(1)</script> & text",
      ]),
    );

    const json = JSON.stringify(page.content);
    expect(json).toContain('"href":"https://example.com/page?a=1&b=2"');
    expect(json).toContain(UPLOADED);
    // With "Track changes" on, deleted text stays in the file.
    expect(json).toContain("Inserted words.");
    expect(json).not.toMatch(/HIDDENTEXT|REMOVEDWORDS|footnote-|↑|\\u000/);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toMatchObject({ type: "image/png" });
  });
});

it("keeps footnotes in .docx files", async () => {
  expect(JSON.stringify((await read("sample.docx")).content)).toContain("The note");
});

it("uses what is in the file, not its name", async () => {
  expect((await read("renamed.doc", bytes("sample.docx"))).title).toBe("Launch plan");
  expect((await read("renamed.docx", bytes("sample.doc"))).title).toBe("Launch plan");
});

it.each(["locked.doc", "locked.docx"])("says that %s has a password", async (name) => {
  await expect(read(name)).rejects.toMatchObject({ problem: "password" });
});

it.each([
  ["text", "Just text"],
  ["nothing", ""],
  ["RTF", "{\\rtf1 Text}"],
  ["part of a .doc file", bytes("sample.doc").slice(0, 3000)],
  ["part of a .docx file", bytes("sample.docx").slice(0, 3000)],
])("says that it cannot read a Word file with %s in it", async (_, content) => {
  await expect(read("bad.doc", content)).rejects.toMatchObject({ problem: "word" });
});

describe("lists in .doc files", () => {
  const item = (text: string, listId: number, listLevel: number, style = {}) =>
    ({
      type: "paragraph",
      styleId: 0,
      styleName: "Normal",
      paraState: { listId, listLevel },
      inlines: [{ type: "text", text, style }],
    }) as unknown as MsDocBlock;
  const kinds = new Map([
    [1, [false, true]],
    [2, [true]],
  ]);
  const html = (blocks: MsDocBlock[]) => docBlocksToHtml({ blocks, styles: [] }, kinds);

  it("can be inside each other, and can skip a level", () => {
    expect(html([item("a", 1, 0), item("b", 1, 1), item("c", 1, 1), item("d", 1, 0)])).toBe(
      "<ul><li><p>a</p><ol><li><p>b</p></li><li><p>c</p></li></ol></li><li><p>d</p></li></ul>",
    );
    expect(html([item("a", 2, 3), item("b", 2, 0), item("c", 1, 0)])).toBe(
      "<ol><li><p>a</p></li></ol><ol><li><p>b</p></li></ol><ul><li><p>c</p></li></ul>",
    );
  });

  it("do not include deleted or hidden items", () => {
    expect(
      html([
        item("a", 1, 0),
        item("gone", 1, 0, { revisionDeleted: true }),
        item("hidden", 1, 0, { hidden: true }),
      ]),
    ).toBe("<ul><li><p>a</p></li></ul>");
  });

  it("stop at the end of a damaged file", () => {
    expect(() => readListKinds(new Uint8Array(10), new Uint8Array(10))).toThrow(RangeError);
    const word = new Uint8Array(800);
    new DataView(word.buffer).setUint32(742, 100, true);
    new DataView(word.buffer).setUint32(750, 100, true);
    const table = new Uint8Array(5000).fill(0xff);
    expect(() => readListKinds(word, table)).toThrow(RangeError);
  });
});
