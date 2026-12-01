/** @type {import("jest").Config} */
module.exports = {
  testEnvironment: "jsdom",
  roots: ["<rootDir>/src", "<rootDir>/config"],
  setupFiles: ["<rootDir>/src/test/polyfills.js"],
  setupFilesAfterEnv: ["<rootDir>/src/test/setup.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
    // As in browsers: its Node.js version does not accept an ArrayBuffer.
    "^mammoth$": "<rootDir>/node_modules/mammoth/mammoth.browser.js",
  },
  // Vite sets this from VITE_API_URL (see vite.config.mts).
  globals: { __API_URL__: "" },
  transform: {
    "^.+\\.(tsx?|m?js)$": [
      "@swc/jest",
      {
        jsc: {
          target: "es2022",
          parser: { syntax: "typescript", tsx: true },
          transform: { react: { runtime: "automatic" } },
        },
      },
    ],
  },
  // Packages are used as they are, except these: their browser builds are ES modules, which Jest
  // cannot load on Node 20. dnd-kit uses the first one.
  transformIgnorePatterns: [
    "[\\\\/]node_modules[\\\\/](?!@preact[\\\\/]signals-core[\\\\/]|@file-viewer[\\\\/]doc[\\\\/])",
  ],
};
