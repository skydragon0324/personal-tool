import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

import { buildTargets, readApiUrl } from "./config/app-env";
import packageJson from "./package.json";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
  // NEXT_PUBLIC_ is only read so that a leftover setting gives a clear error.
  const apiUrl = readApiUrl(loadEnv(mode, root, ["VITE_", "NEXT_PUBLIC_"]));
  const target = buildTargets(packageJson.browserslist);

  return {
    plugins: [react()],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    define: { __API_URL__: JSON.stringify(apiUrl) },
    // Port 3000 is the address in the backend's default CORS_ORIGINS. Fail rather than move to
    // another port, because the backend would reject sign-ins and changes from there.
    server: { port: 3000, strictPort: true },
    preview: { port: 3000, strictPort: true },
    build: { target, cssTarget: target },
  };
});
