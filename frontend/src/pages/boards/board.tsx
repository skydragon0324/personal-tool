import { useMatch, useParams } from "react-router";

import { BoardPage } from "@/features/board/components/board-page";
import { todayISO } from "@/lib/dates";

export default function BoardRoute() {
  const { boardId, docId, pageId } = useParams();
  const showDocuments = useMatch("/boards/:boardId/documents/*") !== null;
  if (!boardId) return null;
  return (
    <BoardPage
      key={boardId}
      boardId={boardId}
      initialDate={todayISO()}
      showDocuments={showDocuments}
      docId={docId ?? null}
      pageId={pageId ?? null}
    />
  );
}
