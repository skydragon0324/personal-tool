import type { TiptapJSON } from "@/features/board/types";
import { TaskRichTextEditor } from "@/features/tasks/components/task-rich-text-editor";

import { DOC_EXTENSIONS } from "../utils/doc-extensions";
import { TaskReferencesProvider } from "./task-reference";

const EMPTY: TiptapJSON = { type: "doc", content: [{ type: "paragraph" }] };

const ignore = () => undefined;

/** A page's content, to read only. */
export function PageContent({ content }: { content: TiptapJSON | null }) {
  return (
    <TaskReferencesProvider content={content}>
      <div className="doc-editor doc-editor-readonly">
        <TaskRichTextEditor
          value={content ?? EMPTY}
          onChange={ignore}
          placeholder=""
          extraExtensions={DOC_EXTENSIONS}
          editable={false}
        />
      </div>
    </TaskReferencesProvider>
  );
}
