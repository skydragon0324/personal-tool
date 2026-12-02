import type { ComponentType } from "react";
import { Navigate, Outlet, useLocation, type RouteObject } from "react-router";

import NotFoundPage from "@/pages/not-found";

import { App } from "./app";
import { RouteError } from "./route-error";

type PageModule = { default: ComponentType };

/** Pages inside the signed-in workspace. Each one is a separate download. */
const workspacePages: Record<string, () => Promise<PageModule>> = {
  today: () => import("@/pages/today"),
  "my-tasks": () => import("@/pages/my-tasks"),
  calendar: () => import("@/pages/calendar"),
  inbox: () => import("@/pages/inbox"),
  reports: () => import("@/pages/reports"),
  notepad: () => import("@/pages/notepad"),
  schedule: () => import("@/pages/schedule"),
  plans: () => import("@/pages/plans/index"),
  "plans/:planId": () => import("@/pages/plans/plan"),
  // Routes next to each other with the same page keep it open when moving between them. So the
  // list of documents, and a board around it, stay as they are.
  docs: () => import("@/pages/docs/index"),
  "docs/:docId": () => import("@/pages/docs/index"),
  "docs/:docId/pages/:pageId": () => import("@/pages/docs/index"),
  "tasks/:taskId": () => import("@/pages/tasks/task"),
  boards: () => import("@/pages/boards/index"),
  "boards/:boardId": () => import("@/pages/boards/board"),
  "boards/:boardId/documents": () => import("@/pages/boards/board"),
  "boards/:boardId/documents/:docId": () => import("@/pages/boards/board"),
  "boards/:boardId/documents/:docId/pages/:pageId": () => import("@/pages/boards/board"),
};

function lazyPage(load: () => Promise<PageModule>) {
  return async () => ({ Component: (await load()).default });
}

/**
 * Downloads the other workspace pages once the browser is idle, so opening them is quick (Next.js
 * did this for visible links). A page that fails here is loaded again when it is opened.
 */
function preloadWorkspacePages(): void {
  const preload = () => {
    for (const load of Object.values(workspacePages)) load().catch(() => undefined);
  };
  // Safari has no requestIdleCallback.
  if ("requestIdleCallback" in window) window.requestIdleCallback(preload);
  else setTimeout(preload, 2000);
}

/** `/` opens Home, keeping anything after `?`. */
function HomeRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/today${search}`} replace />;
}

async function lazyWorkspace() {
  const { WorkspaceLayout } = await import("@/features/shell/components/workspace-layout");
  preloadWorkspacePages();
  return {
    // One layout for all these pages, so the sidebar stays mounted when moving between them.
    Component: function Workspace() {
      return (
        <WorkspaceLayout>
          <Outlet />
        </WorkspaceLayout>
      );
    },
  };
}

export const routes: RouteObject[] = [
  {
    Component: App,
    ErrorBoundary: RouteError,
    // The app shows nothing until it knows the language, so there is nothing to show before that.
    HydrateFallback: () => null,
    children: [
      {
        // Inside App, so an error on a page keeps the app's providers.
        ErrorBoundary: RouteError,
        children: [
          { index: true, Component: HomeRedirect },
          { path: "login", lazy: lazyPage(() => import("@/pages/login")) },
          { path: "register", lazy: lazyPage(() => import("@/pages/register")) },
          {
            lazy: lazyWorkspace,
            children: Object.entries(workspacePages).map(([path, load]) => ({ path, lazy: lazyPage(load) })),
          },
          { path: "*", Component: NotFoundPage },
        ],
      },
    ],
  },
];
