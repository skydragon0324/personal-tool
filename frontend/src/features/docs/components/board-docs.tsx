import { useBoards } from "@/features/board/hooks/use-boards";
import { t } from "@/i18n";

import { useNewDoc } from "../hooks/use-new-doc";
import { DocsWorkspace } from "./docs-workspace";

/** A board's Documents tab: the main Documents page, but only for this board. */
export function BoardDocs({
  boardId,
  boardName,
  docId,
  pageId,
}: {
  boardId: string;
  /** Undefined until the board has loaded. */
  boardName: string | undefined;
  docId: string | null;
  pageId: string | null;
}) {
  // Everyone on a board can create documents there, unless it is archived.
  const board = useBoards(false).data?.find((item) => item.id === boardId && !item.archived_at);
  const { actions, dialogs } = useNewDoc({ id: boardId, name: board?.name ?? "" });

  return (
    <div className="docs-theme flex min-h-0 flex-1 flex-col">
      <DocsWorkspace
        boardId={boardId}
        docId={docId}
        pageId={pageId}
        listTitle={[t("board.viewDocuments"), boardName].filter(Boolean).join(" · ")}
        create={board ? actions : null}
      />
      {dialogs}
    </div>
  );
}
