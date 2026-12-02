import { useRouter } from "@/lib/navigation";
import { useCallback } from "react";

import { useOpenTask } from "@/lib/use-open-task";

import type { AppNotification } from "../types";
import { notificationHref } from "../utils/notification-utils";
import { useNotificationMutations } from "./use-notifications";

/** Mark a notification read and take the user to what it is about. */
export function useOpenNotification() {
  const router = useRouter();
  const openTask = useOpenTask();
  const { markRead } = useNotificationMutations();
  const { mutate } = markRead;

  return useCallback(
    (item: AppNotification) => {
      if (!item.read_at) mutate(item.id);
      if (item.board_id && item.task_id) {
        openTask(item.board_id, item.task_id);
        return;
      }
      router.push(notificationHref(item));
    },
    [mutate, openTask, router],
  );
}
