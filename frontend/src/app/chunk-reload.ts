/**
 * After a deployment, a tab that is still open may ask for page scripts that no longer exist.
 * Loading the address again fetches the new version.
 */
const STORAGE_KEY = "app.chunk-reload-at";
const MIN_INTERVAL_MS = 10_000;

const chunkErrors = new WeakSet<object>();

/** Vite reports every page script or stylesheet it could not load with this event. */
export function trackChunkErrors(): void {
  window.addEventListener("vite:preloadError", (event) => {
    chunkErrors.add(event.payload);
  });
}

export function isChunkError(error: unknown): boolean {
  return typeof error === "object" && error !== null && chunkErrors.has(error);
}

/**
 * Whether to reload now. It says no if it already said yes in the last few seconds, so a file that
 * is really missing cannot cause endless reloads. It also says no if that cannot be remembered.
 */
export function claimChunkReload(now = Date.now()): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(STORAGE_KEY) ?? 0);
    if (now - last < MIN_INTERVAL_MS) return false;
    window.sessionStorage.setItem(STORAGE_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}
