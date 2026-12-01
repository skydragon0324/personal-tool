import { useParams } from "react-router";

import { TaskPage } from "@/features/tasks/components/task-page";

export default function TaskRoute() {
  const { taskId } = useParams();
  if (!taskId) return null;
  return <TaskPage key={taskId} taskId={taskId} />;
}
