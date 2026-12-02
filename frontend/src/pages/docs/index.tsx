import { useParams } from "react-router";

import { DocsPage } from "@/features/docs/components/docs-page";

export default function DocsRoute() {
  const { docId, pageId } = useParams();
  return <DocsPage docId={docId ?? null} pageId={pageId ?? null} />;
}
