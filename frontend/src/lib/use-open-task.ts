import { useCallback } from "react";

import { usePathname, useRouter } from "@/lib/navigation";
import { dispatchOpenTask } from "@/lib/open-task-event";
import { readTaskViewStyle, taskHref } from "@/lib/task-view-style";

/**
 * Opens a task the way the user chose: as a page, or in a modal on its board. When that board is already on screen the page is asked to
 * open it directly (navigating to the same board would not remount it).
 */
export function useOpenTask() {
  const router = useRouter();
  const pathname = usePathname();
  return useCallback(
    (boardId: string, taskId: string) => {
      // Also from the board's Documents tab: the task opens on top of the document.
      const board = `/boards/${boardId}`;
      const isOnBoard = pathname === board || pathname.startsWith(`${board}/`);
      if (readTaskViewStyle() === "modal" && isOnBoard) {
        dispatchOpenTask({ boardId, taskId });
        return;
      }
      router.push(taskHref(boardId, taskId));
    },
    [pathname, router],
  );
}
