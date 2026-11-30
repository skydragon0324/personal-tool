import { Extension, Node, type Editor, type Extensions } from "@tiptap/core";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import { Plugin } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";

import { TaskReferenceView } from "../components/task-reference";
import { isAllowedImage, isAllowedLink, isTaskId } from "./doc-content";

const TaskReferenceNode = Node.create({
  name: "taskReference",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      taskId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-task-reference"),
        renderHTML: ({ taskId }) => ({ "data-task-reference": taskId as string }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-task-reference]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes];
  },

  addNodeView() {
    return ReactNodeViewRenderer(TaskReferenceView, { as: "span" });
  },
});

/**
 * Removes what the server does not accept (images from other sites and unsafe links), however it
 * was added: pasted, dropped or typed as Markdown. Otherwise one paste would stop the page saving.
 */
const DocContentGuard = Extension.create({
  name: "docContentGuard",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (transactions, _oldState, state) => {
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          const tr = state.tr;
          const removed: { from: number; to: number }[] = [];
          state.doc.descendants((node, pos) => {
            if (
              (node.type.name === "image" && !isAllowedImage(node.attrs.src)) ||
              (node.type.name === "taskReference" && !isTaskId(node.attrs.taskId))
            ) {
              removed.push({ from: pos, to: pos + node.nodeSize });
            }
            for (const mark of node.marks) {
              if (mark.type.name === "link" && !isAllowedLink(mark.attrs.href)) {
                tr.removeMark(pos, pos + node.nodeSize, mark);
              }
            }
          });
          // From the end, so the earlier positions stay correct.
          for (const { from, to } of removed.reverse()) tr.delete(from, to);
          return tr.docChanged ? tr : null;
        },
      }),
    ];
  },
});

/** What document pages have on top of the task editor. Keep this one list: a new one restarts the editor. */
export const DOC_EXTENSIONS: Extensions = [
  Table,
  TableRow,
  TableHeader,
  TableCell,
  TaskReferenceNode,
  DocContentGuard,
];

/** Where some selected text is, so a task made from it can be linked next to it. */
export interface TextAnchor {
  from: number;
  to: number;
  text: string;
}

function textBetween(editor: Editor, from: number, to: number): string {
  return editor.state.doc.textBetween(from, to, "\n");
}

export function selectedText(editor: Editor): TextAnchor | null {
  const { from, to } = editor.state.selection;
  const text = textBetween(editor, from, to);
  return text.trim() ? { from, to, text } : null;
}

/**
 * Adds a task reference after the anchor, or at the cursor. If the anchor's text has changed since,
 * or only plain text is allowed there (such as code), the reference gets its own paragraph.
 */
export function insertTaskReference(
  editor: Editor,
  taskId: string,
  anchor: TextAnchor | null = null,
): void {
  const { doc, selection } = editor.state;
  const reference = { type: "taskReference", attrs: { taskId } };
  const unchanged =
    !anchor ||
    (anchor.to <= doc.content.size && textBetween(editor, anchor.from, anchor.to) === anchor.text);
  const position = unchanged ? (anchor?.to ?? selection.to) : doc.content.size;
  const $position = doc.resolve(position);
  const type = editor.schema.nodes.taskReference;
  const fitsHere =
    $position.parent.inlineContent &&
    $position.parent.type.contentMatch.matchType(type) !== null;

  if (fitsHere) {
    editor
      .chain()
      .focus()
      .insertContentAt(position, [{ type: "text", text: " " }, reference, { type: "text", text: " " }])
      .run();
    return;
  }
  const after = $position.depth > 0 ? $position.after(1) : doc.content.size;
  editor.chain().focus().insertContentAt(after, { type: "paragraph", content: [reference] }).run();
}
