import { useParams } from "react-router";

import { DocView } from "@/features/docs/components/doc-view";

export default function DocRoute() {
  const { docId, pageId } = useParams();
  if (!docId) return null;
  return <DocView key={docId} docId={docId} pageId={pageId ?? null} />;
}
