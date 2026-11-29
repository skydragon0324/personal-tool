import { useEffect, useState } from "react";
import { useRouteError } from "react-router";

import { t } from "@/i18n";

import { claimChunkReload, isChunkError } from "./chunk-reload";

/**
 * Shown when a page fails to load or crashes. It uses plain HTML elements because it can also
 * replace the app's providers.
 */
export function RouteError() {
  const error = useRouteError();
  const missingChunk = isChunkError(error);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (!missingChunk) return;
    if (claimChunkReload()) window.location.reload();
    else setGaveUp(true);
  }, [missingChunk]);

  // Nothing to show while the page reloads.
  if (missingChunk && !gaveUp) return null;
  return (
    <main role="alert" className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-xl font-semibold">{t("common.pageError")}</h1>
      <button type="button" className="underline" onClick={() => window.location.reload()}>
        {t("common.reloadPage")}
      </button>
    </main>
  );
}
