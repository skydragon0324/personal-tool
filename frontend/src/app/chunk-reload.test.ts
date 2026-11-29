import { claimChunkReload, isChunkError, trackChunkErrors } from "./chunk-reload";

describe("chunk reload", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("only treats errors reported by Vite as missing page scripts", () => {
    trackChunkErrors();
    const missing = new Error("Failed to fetch dynamically imported module");
    window.dispatchEvent(Object.assign(new Event("vite:preloadError"), { payload: missing }));

    expect(isChunkError(missing)).toBe(true);
    expect(isChunkError(new Error(missing.message))).toBe(false);
    expect(isChunkError(null)).toBe(false);
    expect(isChunkError("error")).toBe(false);
  });

  it("allows one reload, then none for 10 seconds", () => {
    const now = 1_000_000;
    expect(claimChunkReload(now)).toBe(true);
    expect(claimChunkReload(now + 9_999)).toBe(false);
    expect(claimChunkReload(now + 10_000)).toBe(true);
  });

  it("does not reload when it cannot remember that it did", () => {
    const getItem = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(claimChunkReload()).toBe(false);
    getItem.mockRestore();
  });
});
