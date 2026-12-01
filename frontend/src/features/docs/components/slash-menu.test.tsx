import { matchingItems } from "./slash-menu";

const item = (label: string, keywords = "", onlyWhenSearched = false) => ({
  label,
  keywords,
  onlyWhenSearched,
});
const items = [
  item("Heading 1", "h1 title"),
  item("Styled section", "banner callout note"),
  item("2 columns", "columns layout"),
  item("8 columns", "columns layout", true),
];
const found = (query: string) => matchingItems(items, query).map(({ label }) => label);

it("leaves out rare items until something is typed", () => {
  expect(found("")).toEqual(["Heading 1", "Styled section", "2 columns"]);
  expect(found("col")).toEqual(["2 columns", "8 columns"]);
  expect(found("8")).toEqual(["8 columns"]);
});

it("finds items by their other names, with the start of a word first", () => {
  expect(found("Note")).toEqual(["Styled section"]);
  // "title" starts with it, but "Styled" only contains "t".
  expect(found("t")[0]).toBe("Heading 1");
  expect(found("nothing")).toEqual([]);
});
