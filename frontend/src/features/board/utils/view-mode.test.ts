import { isViewMode } from "./view-mode";

describe("view mode", () => {
  it("accepts the current modes", () => {
    expect(isViewMode("board")).toBe(true);
    expect(isViewMode("table")).toBe(true);
    expect(isViewMode("page")).toBe(true);
    expect(isViewMode("progress")).toBe(true);
    expect(isViewMode("calendar")).toBe(false);
  });
});
