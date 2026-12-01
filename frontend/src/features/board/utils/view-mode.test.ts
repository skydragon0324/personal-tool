import { isViewMode } from "./view-mode";

describe("view mode", () => {
  it("accepts the current modes", () => {
    expect(isViewMode("board")).toBe(true);
    expect(isViewMode("table")).toBe(true);
    expect(isViewMode("progress")).toBe(true);
    expect(isViewMode("calendar")).toBe(false);
    // This has its own address instead.
    expect(isViewMode("documents")).toBe(false);
    // A removed view. Boards that remember it open in the Board view.
    expect(isViewMode("page")).toBe(false);
  });
});
