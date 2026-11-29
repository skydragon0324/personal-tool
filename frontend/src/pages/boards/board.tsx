import { useParams } from "react-router";

import { BoardPage } from "@/features/board/components/board-page";
import { todayISO } from "@/lib/dates";

export default function BoardRoute() {
  const { boardId } = useParams();
  if (!boardId) return null;
  return <BoardPage key={boardId} boardId={boardId} initialDate={todayISO()} />;
}
