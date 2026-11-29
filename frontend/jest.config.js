/** @type {import("jest").Config} */
module.exports = {
  testEnvironment: "jsdom",
  roots: ["<rootDir>/src", "<rootDir>/config"],
  setupFiles: ["<rootDir>/src/test/polyfills.js"],
  setupFilesAfterEnv: ["<rootDir>/src/test/setup.ts"],
  moduleNameMapper: { "^@/(.*)$": "<rootDir>/src/$1" },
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
  // Packages are used as they are, except this one (used by dnd-kit): its browser build is an ES
  // module, which Jest cannot load on Node 20.
  transformIgnorePatterns: ["[\\\\/]node_modules[\\\\/](?!@preact[\\\\/]signals-core[\\\\/])"],
};
