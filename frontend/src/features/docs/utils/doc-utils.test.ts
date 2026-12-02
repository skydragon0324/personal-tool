import type { DocPageSummary } from "../types";
import { changedPart } from "../hooks/use-live-session";
import {
  countWords,
  isAllowedImage,
  isAllowedLink,
  linkFromInput,
  readingMinutes,
  referencedIds,
  taskFromText,
} from "./doc-content";
import { insertMention, matchingPeople, mentionedIds, mentionQueryAt, splitMentions } from "./mentions";
import { ancestorIds, childPages, flattenPages, subtreeIds } from "./page-tree";

const TASK = "11111111-2222-4333-8444-555555555555";
const IMAGE = `http://localhost:8000/api/v1/doc-attachments/${TASK}/download`;

describe("what a page can contain", () => {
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

it("makes a task's title from the first line of the text, and keeps the rest as details", () => {
  expect(taskFromText("  Buy paper ")).toEqual({ title: "Buy paper", details: "" });
  expect(taskFromText("Buy paper\nA4, white")).toEqual({
    title: "Buy paper",
    details: "Buy paper\nA4, white",
  });
  const long = "x".repeat(200);
  expect(taskFromText(long)).toEqual({ title: "x".repeat(160), details: long });
});

it.each([
  ["example.com/a", "https://example.com/a"],
  ["localhost:3000", "https://localhost:3000"],
  ["tel:123", "tel:123"],
  ["ann@example.com", "mailto:ann@example.com"],
  ["/docs/1", "/docs/1"],
  ["http://example.com", "http://example.com"],
  ["javascript:alert(1)", null],
  ["  ", null],
])("makes a link from %j", (input, link) => {
  expect(linkFromInput(input)).toBe(link);
});

it("finds each task or page a page refers to once, at any depth", () => {
  const task = { type: "taskReference", attrs: { taskId: TASK } };
  const content = {
    type: "doc",
    content: [{ type: "toggle", content: [{ type: "paragraph", content: [task, task] }] }],
  };
  expect(referencedIds(content, "taskReference")).toEqual([TASK]);
  expect(referencedIds(content, "pageReference")).toEqual([]);
  expect(referencedIds(null, "taskReference")).toEqual([]);
});

it.each([
  ["", 0],
  ["One, two – three!", 3],
  ["don't re-use 3 things", 4],
  ["\u041f\u0440\u0438\u0432\u0435\u0442, \u043c\u0438\u0440", 2],
  ["\u4f60\u597d world", 3],
])("counts the words in %j", (text, count) => {
  expect(countWords(text)).toBe(count);
});

it("rounds reading time, but never to nothing", () => {
  expect([0, 1, 290, 500].map(readingMinutes)).toEqual([0, 1, 1, 3]);
});

it.each([
  ["Title", "Title!", { start: 5, removed: 0, added: "!" }],
  ["Old title", "New title", { start: 0, removed: 3, added: "New" }],
  ["aaa", "aa", { start: 2, removed: 1, added: "" }],
  // These two start with the same half of a character.
  ["\u{1F600}", "\u{1F601}", { start: 0, removed: 2, added: "\u{1F601}" }],
])("finds what changed from %j to %j", (before, after, change) => {
  expect(changedPart(before, after)).toEqual(change);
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
    icon: null,
    is_protected: false,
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
