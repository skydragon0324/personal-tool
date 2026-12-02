import { PageHeader } from "@/features/shell/components/page-header";
import { t } from "@/i18n";

import { useNewDoc } from "../hooks/use-new-doc";
import { DocsWorkspace } from "./docs-workspace";

/** Find, open, create and organize documents from every board. */
export function DocsPage({ docId, pageId }: { docId: string | null; pageId: string | null }) {
  const { actions, dialogs } = useNewDoc(null);

  return (
    <div className="docs-theme flex h-full min-h-0 flex-col">
      <PageHeader title={t("shell.docs")} description={t("docs.pageDescription")} />
      <DocsWorkspace
        boardId={null}
        docId={docId}
        pageId={pageId}
        listTitle={t("shell.docs")}
        create={actions}
      />
      {dialogs}
    </div>
  );
}
