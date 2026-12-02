// The order matters: Tailwind's reset, then Mantine, then the app's own styles.
import "@/styles/tailwind-base.css";
import "@mantine/core/styles.css";
import "@mantine/dates/styles.css";
import "@mantine/notifications/styles.css";
import "@mantine/tiptap/styles.css";
import "@/styles/globals.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";

import { trackChunkErrors } from "@/app/chunk-reload";
import { routes } from "@/app/routes";
import { withoutTrailingSlash } from "@/lib/navigation";

trackChunkErrors();

// Before the router reads the address.
const cleanUrl = withoutTrailingSlash(window.location);
if (cleanUrl) window.history.replaceState(null, "", cleanUrl);

const container = document.getElementById("root");
if (!container) throw new Error("index.html has no #root element");

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={createBrowserRouter(routes)} />
  </StrictMode>,
);
