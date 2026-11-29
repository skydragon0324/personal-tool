/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./index.html",
    "./src/app/**/*.{ts,tsx}",
    "./src/pages/**/*.{ts,tsx}",
    "./src/components/**/*.{ts,tsx}",
    "./src/features/**/*.{ts,tsx}",
  ],
  darkMode: ["class", '[data-mantine-color-scheme="dark"]'],
  theme: {
    extend: {
      colors: {
        ink: "var(--app-text)",
        background: "var(--app-bg)",
        surface: "var(--app-surface)",
        "surface-muted": "var(--app-surface-muted)",
        "text-muted": "var(--app-text-muted)",
        border: "var(--app-border)",
        primary: "var(--app-primary)",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "ui-serif", "Georgia", "serif"],
      },
    },
  },
  plugins: [],
};
