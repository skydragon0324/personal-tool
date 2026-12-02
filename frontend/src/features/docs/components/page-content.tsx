import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, useEditor } from "@tiptap/react";
import { useMemo } from "react";

import type { TiptapJSON } from "@/features/board/types";

import { docBehavior, NO_HANDLERS } from "../editor/doc-behavior";
import { docSchema } from "../editor/doc-schema";
import { ATOM_VIEWS } from "./block-atoms";
import { DocContext, useDocContext } from "./doc-context";
import { ReferencesProvider } from "./references";

const EMPTY: TiptapJSON = { type: "doc", content: [{ type: "paragraph" }] };

/** Saved content that is not live, such as an earlier version. Give it a new key for new content. */
export function PageContent({ content, label }: { content: TiptapJSON | null; label: string }) {
  const outer = useDocContext();
  const context = useMemo(() => ({ ...outer, readOnly: true }), [outer]);
  const editor = useEditor({
    editable: false,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: [
      ...docSchema({ atoms: ATOM_VIEWS }),
      ...docBehavior({ current: NO_HANDLERS }),
      Placeholder.configure({ placeholder: "" }),
    ],
    content: Array.isArray(content?.content) && content.content.length ? content : EMPTY,
    editorProps: { attributes: { role: "document", "aria-label": label, tabindex: "0" } },
  });

  return (
    <DocContext.Provider value={context}>
      <ReferencesProvider editor={editor}>
        <EditorContent editor={editor} className="doc-content" />
      </ReferencesProvider>
    </DocContext.Provider>
  );
}
