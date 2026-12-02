import packageJson from "../package.json";
import { buildTargets, readApiUrl } from "./app-env";

describe("readApiUrl", () => {
  it("accepts http and https addresses and drops trailing slashes", () => {
    expect(readApiUrl({ VITE_API_URL: " https://tasks.example.com/ " })).toBe("https://tasks.example.com");
    expect(readApiUrl({ VITE_API_URL: "http://10.0.0.5:8000" })).toBe("http://10.0.0.5:8000");
  });

  it("may be left out", () => {
    expect(readApiUrl({})).toBe("");
    expect(readApiUrl({ VITE_API_URL: "  " })).toBe("");
  });

  it.each([
    ["tasks.example.com", "full address"],
    ["/api", "full address"],
    ["ftp://tasks.example.com", "http:// or https://"],
    ["https://user:secret@tasks.example.com", "user name or password"],
    ["https://tasks.example.com?x=1", "query string"],
  ])("rejects %s", (value, message) => {
    expect(() => readApiUrl({ VITE_API_URL: value })).toThrow(message);
  });

  it("explains the rename when only the old Next.js variable is set", () => {
    expect(() => readApiUrl({ NEXT_PUBLIC_API_URL: "https://tasks.example.com" })).toThrow("Rename it to VITE_API_URL");
    expect(
      readApiUrl({ NEXT_PUBLIC_API_URL: "https://old.example.com", VITE_API_URL: "https://new.example.com" }),
    ).toBe("https://new.example.com");
  });
});

describe("buildTargets", () => {
  it("keeps the supported browsers, including Chrome 103", () => {
    expect(buildTargets(packageJson.browserslist)).toEqual([
      "chrome103",
      "edge103",
      "firefox101",
      "safari15.4",
      "ios15.4",
    ]);
  });

  it("rejects entries it cannot turn into a build target", () => {
    expect(() => buildTargets(["last 2 versions"])).toThrow("Unsupported Browserslist entry");
  });
});
