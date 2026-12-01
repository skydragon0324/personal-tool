/** `colorName` gives their names. */
export const COLOR_NAMES = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
] as const;
export type ColorName = (typeof COLOR_NAMES)[number];

/** See-through, so text stays readable on them in light and dark mode. */
export const BACKGROUNDS: Record<ColorName, string> = {
  gray: "rgba(120, 130, 140, 0.18)",
  red: "rgba(239, 68, 68, 0.18)",
  orange: "rgba(249, 115, 22, 0.2)",
  yellow: "rgba(234, 179, 8, 0.28)",
  green: "rgba(34, 197, 94, 0.2)",
  teal: "rgba(20, 184, 166, 0.2)",
  blue: "rgba(59, 130, 246, 0.2)",
  violet: "rgba(139, 92, 246, 0.2)",
  pink: "rgba(236, 72, 153, 0.18)",
};

/** For text, badges and banners. */
export const ACCENTS: Record<ColorName, string> = {
  gray: "#868e96",
  red: "#fa5252",
  orange: "#fd7e14",
  yellow: "#fab005",
  green: "#40c057",
  teal: "#12b886",
  blue: "#228be6",
  violet: "#7950f2",
  pink: "#e64980",
};

const COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]{1,30}|rgba?\([0-9., %]{1,40}\))$/i;

/** The colour, if it is one the server accepts. Anything else could add to a style. */
export function safeColor(value: unknown): string | null {
  return typeof value === "string" && COLOR.test(value) ? value : null;
}

export function safeFont(value: unknown): string | null {
  return typeof value === "string" && /^[\w ,'"-]{1,100}$/.test(value) ? value : null;
}
