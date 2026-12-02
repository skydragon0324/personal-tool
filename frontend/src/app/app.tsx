import { useEffect } from "react";
import { Outlet, ScrollRestoration } from "react-router";

import { Providers } from "@/features/shell/components/providers";
import { t } from "@/i18n";

import { RouteAnnouncer } from "./route-announcer";

/** What every page shares. */
export function App() {
  return (
    <>
      {/* New pages start at the top; Back and Forward return to the earlier position. It is outside
          Providers because changing the language remounts everything inside. */}
      <ScrollRestoration />
      <Providers>
        <AppTitle />
        <Outlet />
      </Providers>
      <RouteAnnouncer />
    </>
  );
}

/**
 * The default tab title, in the current language. It comes before the page, so a page that sets
 * its own title does so afterwards.
 */
function AppTitle() {
  useEffect(() => {
    document.title = t("common.appName");
  }, []);
  return null;
}
