import { readImport, type ImportedPage } from "./doc-import";

const ID = "11111111-2222-3333-4444-555555555555";
const UPLOADED = `/api/v1/doc-attachments/${ID}/download`;
const upload = jest.fn<Promise<string>, [File]>(() => Promise.resolve(UPLOADED));

beforeEach(() => upload.mockClear());

interface Block {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  content?: Block[];
}

const read = (name: string, text: string) => readImport(new File([text], name), upload);
const blocks = (page: ImportedPage) => (page.content as unknown as Block).content ?? [];
const textOf = (block: Block): string =>
  block.text ?? (block.content ?? []).map(textOf).join("");

describe("Markdown", () => {
  it("becomes blocks, with the first heading as the title and the others one level up", async () => {
    const page = await read(
      "plan.md",
      [
        "# Release *plan*",
        "",
        "Intro with **bold** and [a link](https://example.com).",
        "",
        "## Goals",
        "",
        "- [x] Done",
        "- [ ] Not done",
        "",
        "- plain",
        "- list",
        "",
        "| Name | Due |",
        "| --- | --- |",
        "| Notes | Friday |",
        "",
        "```js",
        "code();",
        "```",
        "",
        "> Quote",
      ].join("\n"),
    );
    expect(page).toMatchObject({ title: "Release plan", imagesLeftOut: 0 });
    const types = blocks(page).map((block) => block.type);
    expect(types).toEqual(
      expect.arrayContaining(["paragraph", "heading", "table", "codeBlock", "blockquote"]),
    );
    expect(blocks(page)[1]).toMatchObject({ type: "heading", attrs: { level: 1 } });
    expect(JSON.stringify(page.content)).toContain('"href":"https://example.com"');
  });

  it("keeps a checklist's checked items, and does not change ordinary lists", async () => {
    const page = await read("list.md", "- [x] Done\n- [ ] Not **done**\n\ntext\n\n- [maybe](/a)\n- b");
    const [checklist, , list] = blocks(page);
    expect(checklist).toMatchObject({
      type: "taskList",
      content: [{ attrs: { checked: true } }, { attrs: { checked: false } }],
    });
    expect((checklist.content ?? []).map(textOf)).toEqual(["Done", "Not done"]);
    expect(list.type).toBe("bulletList");
  });

  it("uses the file's name when there is no single first heading", async () => {
    const page = await read("My notes.md", "Text first\n\n# One\n\n# Two");
    expect(page.title).toBe("My notes");
    expect(blocks(page).map(textOf)).toEqual(["Text first", "One", "Two"]);
  });

  it("shows HTML in it as text", async () => {
    const page = await read("a.md", "<img src=x onerror=alert(1)>");
    expect(blocks(page).map(textOf).join()).toContain("<img");
  });
});

describe("HTML", () => {
  it("leaves out anything that can run, load or only means something in another app", async () => {
    const page = await read(
      "page.html",
      `<!doctype html><head><title>T</title><style>p{color:red}</style></head><body>
        <script>alert(1)</script><iframe src="https://example.com"></iframe>
        <p onclick="alert(1)">Text <a href="javascript:alert(1)">bad link</a></p>
        <div data-synced-block="${ID}"></div><p><span data-task-reference="${ID}">Task</span></p>
      </body>`,
    );
    const json = JSON.stringify(page.content);
    expect(json).not.toMatch(/script|alert|example|syncedBlock|taskReference|color/);
    expect(json).toContain("bad link");
  });

  it("uploads images inside the file, and leaves out those from other sites", async () => {
    const page = await read(
      "images.html",
      `<p>a</p><img alt="Chart" src="data:image/png;base64,iVBORw0KGgo=">
       <img alt="Remote" src="https://example.com/track.png">
       <img alt="Vector" src="data:image/svg+xml;base64,PHN2Zz4=">
       <img alt="Ours" src="${UPLOADED}">`,
    );
    expect(page.imagesLeftOut).toBe(2);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toMatchObject({ name: "image-1.png", type: "image/png" });
    const images = blocks(page).filter((block) => block.type === "image");
    expect(images.map((image) => image.attrs?.alt)).toEqual(["Chart", "Ours"]);
    expect(JSON.stringify(page.content)).not.toContain("example");
  });

  it("is still imported when an image cannot be uploaded", async () => {
    upload.mockRejectedValueOnce(new Error("too large"));
    const page = await read("a.html", `<p>a</p><img src="data:image/png;base64,iVBORw0KGgo=">`);
    expect(page.imagesLeftOut).toBe(1);
    expect(textOf(blocks(page)[0])).toBe("a");
  });

  it("reads what this app exports, including checklists and merged cells", async () => {
    const page = await read(
      "export.html",
      `<article><h1>Plan</h1><p>Intro</p><h2>Goals</h2>
       <ul class="checklist"><li><input type="checkbox" disabled checked><div><p>Done</p></div></li></ul>
       <table><tbody><tr><td colspan="2" style="background:red;text-align:right"><p>Both</p></td></tr>
       <tr><td>a</td><td>b</td></tr></tbody></table></article>`,
    );
    expect(page.title).toBe("Plan");
    const [, heading, checklist, table] = blocks(page);
    expect(heading).toMatchObject({ type: "heading", attrs: { level: 1 } });
    expect(checklist).toMatchObject({
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked: true } }],
    });
    expect(textOf(checklist)).toBe("Done");
    expect(table.content?.[0].content?.[0].attrs).toMatchObject({
      colspan: 2,
      cellAlign: "right",
    });
  });
});

describe("other files", () => {
  it("reads text and tables", async () => {
    const text = await read("notes.txt", "﻿Line <b>1</b>\r\nLine 2");
    expect(blocks(text).map(textOf)).toEqual(["Line <b>1</b>", "Line 2"]);
    const table = await read("data.csv", 'Name,Due\n"Plan, v2",Friday');
    expect(blocks(table)[0].type).toBe("table");
    expect(textOf(blocks(table)[0])).toBe("NameDuePlan, v2Friday");
  });

  it("refuses files it cannot read", async () => {
    await expect(read("file.xlsx", "x")).rejects.toThrow("type");
    const big = new File(["x"], "big.md");
    Object.defineProperty(big, "size", { value: 11_000_000 });
    await expect(readImport(big, upload)).rejects.toThrow("size");
  });
});
