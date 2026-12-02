/**
 * Checks the build-time settings. vite.config.mts calls this, so a wrong value stops `npm run dev`
 * and `npm run build` with a clear message instead of producing an app that cannot reach the API.
 */
export function readApiUrl(env: Record<string, string | undefined>): string {
  const value = env.VITE_API_URL?.trim() ?? "";

  if (!value) {
    if (env.NEXT_PUBLIC_API_URL?.trim()) {
      throw new Error(
        "NEXT_PUBLIC_API_URL is no longer used. Rename it to VITE_API_URL in frontend/.env.local (or your build environment).",
      );
    }
    // Not set: the app uses port 8000 on the host it was loaded from (see src/lib/api-client.ts).
    return "";
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("VITE_API_URL must be a full address such as https://tasks.example.com.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("VITE_API_URL must start with http:// or https://.");
  }
  // Everything in this value ends up in the public JavaScript files.
  if (url.username || url.password) throw new Error("VITE_API_URL must not contain a user name or password.");
  if (url.search || url.hash) throw new Error("VITE_API_URL must not contain a query string or #fragment.");

  return value.replace(/\/+$/, "");
}

const TARGET_NAMES: Record<string, string> = {
  chrome: "chrome",
  edge: "edge",
  firefox: "firefox",
  safari: "safari",
  ios_saf: "ios",
};

/**
 * Turns the Browserslist entries in package.json ("chrome >= 103") into Vite build targets
 * ("chrome103"), so JavaScript, CSS and Autoprefixer all use the same list of browsers.
 */
export function buildTargets(browsers: readonly string[]): string[] {
  return browsers.map((entry) => {
    const match = /^(\w+) >= (\d+(?:\.\d+)?)$/.exec(entry);
    const name = match ? TARGET_NAMES[match[1]] : undefined;
    if (!match || !name) throw new Error(`Unsupported Browserslist entry "${entry}". Use the form "chrome >= 103".`);
    return `${name}${match[2]}`;
  });
}
