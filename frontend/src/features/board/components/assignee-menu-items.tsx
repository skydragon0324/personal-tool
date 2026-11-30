import { Menu } from "@mantine/core";

import { t } from "@/i18n";

import type { BoardPerson, TaskSummary } from "../types";

interface AssigneeMenuItemsProps {
  task: TaskSummary;
  people: BoardPerson[];
  /** Replace the task's assignees with `userIds`. */
  onAssign: (task: TaskSummary, userIds: string[]) => void;
}

/** Menu items to assign people to a task. Several can be picked without closing the menu. */
export function AssigneeMenuItems({ task, people, onAssign }: AssigneeMenuItemsProps) {
  const ids = (task.assignees ?? []).map((item) => item.id);
  return (
    <>
      <Menu.Label>{t("task.assignTo")}</Menu.Label>
      {/* Long member lists scroll instead of stretching the menu off the screen. */}
      <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: "min(15rem, 40vh)" }}>
        {people.map((person) => {
          const assigned = ids.includes(person.user_id);
          return (
            <Menu.Item
              key={person.user_id}
              closeMenuOnClick={false}
              onClick={() =>
                onAssign(
                  task,
                  assigned ? ids.filter((id) => id !== person.user_id) : [...ids, person.user_id],
                )
              }
              rightSection={assigned ? "✓" : null}
            >
              {person.display_name}
            </Menu.Item>
          );
        })}
      </div>
      {ids.length ? (
        <Menu.Item onClick={() => onAssign(task, [])}>{t("task.unassignEveryone")}</Menu.Item>
      ) : null}
    </>
  );
}
