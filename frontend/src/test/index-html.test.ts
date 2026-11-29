import { readFileSync } from "fs";
import { join } from "path";

import { ColorSchemeScript } from "@mantine/core";
import { render } from "@testing-library/react";
import { createElement } from "react";

import { NORMALIZE_COLOR_SCHEME_SCRIPT } from "@/features/board/utils/color-scheme";
import { en } from "@/i18n/en";

const html = readFileSync(join(__dirname, "../../index.html"), "utf8");
const page = new DOMParser().parseFromString(html, "text/html");
const withoutSpaces = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, "");

describe("index.html", () => {
  it("sets the stored colour scheme before the app script, with the same code as the app", () => {
    const [normalize, mantine, app] = Array.from(page.querySelectorAll("script"));
    expect(normalize.textContent).toBe(NORMALIZE_COLOR_SCHEME_SCRIPT);

    const { container } = render(createElement(ColorSchemeScript, { defaultColorScheme: "light" }));
    const expected = withoutSpaces(container.querySelector("script")?.textContent);
    expect(expected).not.toBe("");
    expect(withoutSpaces(mantine.textContent)).toBe(expected);

    expect(app.getAttribute("src")).toBe("/src/main.tsx");
  });

  it("does not make the page wait for Google Fonts", () => {
    const fonts = page.querySelector('link[rel="stylesheet"][href^="https://fonts.googleapis.com/"]');
    expect(fonts?.getAttribute("media")).toBe("print");
    expect(fonts?.getAttribute("onload")).toBe("this.media='all'");
  });

  it("keeps the title, language, icon and viewport", () => {
    expect(page.title).toBe(en.common.appName);
    expect(page.documentElement.lang).toBe("en");
    expect(page.documentElement.getAttribute("data-mantine-color-scheme")).toBe("light");
    expect(page.body.className).toBe("antialiased");
    expect(page.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("/favicon.ico");
    expect(page.querySelector('meta[name="viewport"]')?.getAttribute("content")).toBe(
      "minimum-scale=1, initial-scale=1, width=device-width",
    );
  });
});
