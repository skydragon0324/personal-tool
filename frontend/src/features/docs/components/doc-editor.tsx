import { useQueryClient } from "@tanstack/react-query";
import type { Editor, JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import Placeholder from "@tiptap/extension-placeholder";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";

import type { TiptapJSON } from "@/features/board/types";
import { useAuth } from "@/features/auth/components/auth-provider";
import {
  CheckCircleIcon,
  RefreshIcon,
  TableViewIcon,
} from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { notifyApiError, notifySuccess } from "@/lib/notify";

import { docKeys } from "../api/doc-queries";
import { docBehavior, NO_HANDLERS, type EditorHandlers } from "../editor/doc-behavior";
import {
  canInsertLayout,
  insertBlock,
  insertLayout,
  copyBlock,
  wrapSelection,
  type Found,
} from "../editor/doc-commands";
import { ACCENTS, type ColorName } from "../editor/colors";
import { docSchema, MAX_COLUMNS } from "../editor/doc-schema";
import type { BlockIcon } from "../editor/icons";
import { textStyles, type BlockActions } from "../editor/menus";
import { setPassages, type Passage } from "../editor/passages";
import { findBlock, makeAnchor, saveBlock, type PassageAnchor } from "../editor/positions";
import {
  insertReference,
  replaceWithReference,
  saveSelection,
  selectionAsPage,
  type SavedSelection,
} from "../editor/selection-actions";
import { taskFromText } from "../utils/doc-content";
import { findSession, personColor, type LiveSession } from "../utils/live-session";
import { ATOM_VIEWS } from "./block-atoms";
import { BlockHandles } from "./block-handles";
import { useDocContext } from "./doc-context";
import * as icons from "./doc-icons";
import { ReferencesProvider } from "./references";
import { SelectionToolbar } from "./selection-toolbar";
import { SlashMenu, type SlashItem } from "./slash-menu";
import { blockPreview, ColumnsPreview, SectionPreview } from "./slash-preview";
import { PagePickerModal, TaskFromTextModal, TaskPickerModal } from "./task-dialogs";

const NO_PASSAGES: Passage[] = [];

const TEXT_ICONS: Record<string, ReactNode> = {
  text: <icons.TextIcon />,
  bulletList: <icons.BulletsIcon />,
  orderedList: <icons.NumbersIcon />,
  taskList: <icons.ChecklistIcon />,
  toggle: <icons.ToggleIcon />,
  blockquote: <icons.QuoteIcon />,
  pullQuote: <icons.QuoteIcon />,
  codeBlock: <icons.CodeIcon />,
};

function textDescription(id: string): string {
  switch (id) {
    case "text":
      return t("docEditor.textInfo");
    case "bulletList":
      return t("docEditor.bulletListInfo");
    case "orderedList":
      return t("docEditor.orderedListInfo");
    case "taskList":
      return t("docEditor.checklistInfo");
    case "toggle":
      return t("docEditor.toggleInfo");
    case "blockquote":
      return t("docEditor.quoteInfo");
    case "pullQuote":
      return t("docEditor.pullQuoteInfo");
    case "codeBlock":
      return t("docEditor.codeBlockInfo");
    default:
      return t("docEditor.headingInfo");
  }
}

function toNodes(editor: Editor, content: TiptapJSON): ProseMirrorNode {
  return editor.schema.nodeFromJSON(content);
}

/**
 * The text of a page or synced block, shared live with everyone who has it open. There is no fixed
 * toolbar: the controls appear next to what they are for. Readers get the same text, read-only.
 */
export function DocEditor({
  session,
  editable,
  label,
  passages = NO_PASSAGES,
  onComment = null,
  onOpenThread,
  onEditor,
}: {
  session: LiveSession;
  editable: boolean;
  /** For screen readers. */
  label: string;
  /** The passages that have comments. Always pass the same list while they stay the same. */
  passages?: Passage[];
  /** Starts a comment on the selected text. Null for people who cannot comment. */
  onComment?: ((anchor: PassageAnchor) => void) | null;
  onOpenThread?: (id: string) => void;
  /** Called with the editor when it is ready, and with null when it closes. */
  onEditor?: (editor: Editor | null) => void;
}) {
  const { docId, pageId, boardId, insideSyncedBlock } = useDocContext();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const shellRef = useRef<HTMLDivElement>(null);
  const handlers = useRef<EditorHandlers>(NO_HANDLERS);
  const filesRef = useRef<(files: File[]) => void>(() => undefined);
  const editorRef = useRef<Editor | null>(null);

  const editor = useEditor(
    {
      editable,
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      extensions: [
        ...docSchema({ atoms: ATOM_VIEWS, insideSyncedBlock }),
        ...docBehavior(handlers),
        Collaboration.configure({ fragment: session.content }),
        CollaborationCursor.configure({
          provider: session,
          user: { name: user?.display_name ?? "", color: personColor(user?.id ?? "") },
        }),
        Placeholder.configure({
          placeholder: () => t("docEditor.placeholder"),
          includeChildren: true,
        }),
      ],
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": label,
          "aria-readonly": String(!editable),
          // Text that cannot be edited is otherwise skipped by the Tab key.
          tabindex: "0",
        },
        handlePaste: (view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          // Spreadsheets also copy a picture of the cells. The cells themselves are better.
          const html = event.clipboardData?.getData("text/html") ?? "";
          if (!files.length || !view.editable || /<table/i.test(html)) return false;
          event.preventDefault();
          filesRef.current(files);
          return true;
        },
        handleDrop: (view, event, _slice, moved) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (moved || !files.length || !view.editable) return false;
          event.preventDefault();
          const place = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (place) editorRef.current?.commands.setTextSelection(place.pos);
          filesRef.current(files);
          return true;
        },
      },
    },
    [session, editable, insideSyncedBlock, label],
  );
  editorRef.current = editor;

  useEffect(() => {
    onEditor?.(editor);
    return () => onEditor?.(null);
  }, [editor, onEditor]);

  useEffect(() => {
    if (editor && !editor.isDestroyed) setPassages(editor, passages);
  }, [editor, passages]);

  // Menus are outside the editor's element, but React still tells their parents about focus.
  const [focused, setFocused] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepFocused = () => {
    if (blurTimer.current !== null) clearTimeout(blurTimer.current);
    blurTimer.current = null;
  };
  useEffect(() => keepFocused, []);
  const onFocus = (event: FocusEvent) => {
    event.stopPropagation();
    keepFocused();
    setFocused(true);
  };
  const onBlur = (event: FocusEvent) => {
    event.stopPropagation();
    if (!editable) return;
    keepFocused();
    // Wait, because focus may be moving to one of the menus.
    blurTimer.current = setTimeout(() => setFocused(false), 150);
  };

  // Text that cannot be edited has a selection, but not the focus.
  useEffect(() => {
    if (!editor || editable) return;
    const onSelection = () => {
      const selection = document.getSelection();
      if (editor.isDestroyed) return;
      setFocused(
        selection !== null &&
          !selection.isCollapsed &&
          editor.view.dom.contains(selection.anchorNode),
      );
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [editable, editor]);

  const [picking, setPicking] = useState<"task" | "page" | null>(null);
  const [taskText, setTaskText] = useState<SavedSelection | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);

  async function insertFiles(files: File[]) {
    setUploading((count) => count + files.length);
    for (const file of files) {
      try {
        const isImage = /^image\/(png|jpeg|gif|webp)$/.test(file.type);
        const uploaded = await (isImage
          ? apiClient.uploadDocImage(docId, file)
          : apiClient.uploadDocFile(docId, file));
        const current = editorRef.current;
        if (!current || current.isDestroyed || !current.isEditable) continue;
        const { image, fileAttachment } = current.schema.nodes;
        const name = uploaded.original_name;
        insertBlock(
          current,
          isImage
            ? image.create({ src: uploaded.download_url, alt: name.replace(/\.[^.]+$/, "") })
            : fileAttachment.create({ attachmentId: uploaded.id, name }),
        );
      } catch (error) {
        notifyApiError(error, t("docEditor.couldNotUpload", { name: file.name }));
      } finally {
        setUploading((count) => count - 1);
      }
    }
  }
  filesRef.current = (files) => void insertFiles(files);

  function addReference(reference: JSONContent, saved: SavedSelection | null) {
    const current = editorRef.current;
    if (!current || current.isDestroyed || !current.isEditable) return;
    insertReference(current, reference, saved);
    // Save now, so the other side of the link also shows it straight away.
    void session.flush();
  }

  /** Adds a page below this one, and links to it. With `saved`, that text moves to the new page. */
  async function addSubpage(saved: SavedSelection | null) {
    const current = editorRef.current;
    if (!current) return;
    const title = saved ? taskFromText(saved.text).title : t("docs.untitledPage");
    const content = saved ? selectionAsPage(current) : null;
    try {
      const page = await apiClient.createDocPage(docId, {
        title,
        parent_page_id: pageId,
        // A single line is already the title.
        content: saved && taskFromText(saved.text).details ? content : null,
      });
      await queryClient.invalidateQueries({ queryKey: docKeys.detail(docId) });
      const reference = { type: "pageReference", attrs: { pageId: page.id } };
      const after = editorRef.current;
      if (saved && after && !after.isDestroyed && after.isEditable) {
        replaceWithReference(after, reference, saved);
        void session.flush();
      } else {
        addReference(reference, null);
      }
      notifySuccess(t("docEditor.subpageAdded", { title: page.title }));
    } catch (error) {
      notifyApiError(error, t("docs.couldNotAddPage"));
    }
  }

  async function addSyncedBlock(block: Found | null) {
    const current = editorRef.current;
    if (!current) return;
    const saved = block && saveBlock(current.state, block.pos);
    const before = block ? JSON.stringify(block.node.toJSON()) : "";
    const content = {
      type: "doc",
      content: [block ? (block.node.toJSON() as JSONContent) : { type: "paragraph" }],
    };
    if (before.includes('"syncedBlock"')) {
      notifyApiError(new Error(t("docEditor.syncedInside")), t("docEditor.couldNotSync"));
      return;
    }
    try {
      const synced = await apiClient.createSyncedBlock(pageId, content);
      const after = editorRef.current;
      if (!after || after.isDestroyed || !after.isEditable) return;
      const node = after.schema.nodes.syncedBlock.create({ syncedId: synced.id });
      if (!saved) {
        insertBlock(after, node);
        return;
      }
      const found = findBlock(after.state, saved);
      if (!found || JSON.stringify(found.node.toJSON()) !== before) {
        // Replacing it now would lose what someone has just written.
        notifyApiError(new Error(t("docEditor.changedMeanwhile")), t("docEditor.couldNotSync"));
        return;
      }
      after.view.dispatch(
        after.state.tr.replaceWith(found.pos, found.pos + found.node.nodeSize, node),
      );
      void session.flush();
    } catch (error) {
      notifyApiError(error, t("docEditor.couldNotSync"));
    }
  }

  const blockActions: BlockActions = {
    makeSynced: (block) => void addSyncedBlock(block),
    copySynced: (block) => {
      const current = editorRef.current;
      if (current && copyBlock(current, block.pos)) notifySuccess(t("docEditor.syncedCopied"));
    },
    unlinkSynced: (block) => {
      const id = String(block.node.attrs.syncedId);
      const current = editorRef.current;
      const saved = current && saveBlock(current.state, block.pos);
      const open = findSession(id);
      const load = async () =>
        open?.getState().synced ? open.contentJSON() : (await apiClient.getDocPage(id)).content;
      void load()
        .then((content) => {
          const after = editorRef.current;
          const found = after && saved && findBlock(after.state, saved);
          if (!found || found.node.attrs.syncedId !== id || !after.isEditable) return;
          const blocks = toNodes(after, content ?? { type: "doc" }).content;
          const { paragraph } = after.schema.nodes;
          after.view.dispatch(
            after.state.tr.replaceWith(
              found.pos,
              found.pos + found.node.nodeSize,
              blocks.size ? blocks : paragraph.create(),
            ),
          );
        })
        .catch((error: unknown) => notifyApiError(error, t("docEditor.couldNotUnlink")));
    },
  };

  function slashItems(): SlashItem[] {
    const current = editorRef.current;
    if (!current) return [];
    const { nodes } = current.schema;
    const item = (
      group: string,
      id: string,
      label: string,
      description: string,
      icon: ReactNode,
      keywords: string,
      run: () => unknown,
    ): SlashItem => ({
      id,
      group,
      label,
      description,
      icon,
      keywords,
      run,
      preview: blockPreview(id),
    });

    const text = textStyles(current)
      .filter((style) => style.id !== "banner")
      .map(({ id, label, keywords, run }) =>
        item(
          t("docEditor.groupText"),
          id,
          label,
          textDescription(id),
          TEXT_ICONS[id] ?? <icons.HeadingIcon />,
          keywords,
          run,
        ),
      );

    const layout = t("docEditor.groupLayout");
    const section = (
      id: string,
      label: string,
      description: string,
      keywords: string,
      color: ColorName | null,
      icon: BlockIcon | null,
    ): SlashItem => ({
      id,
      group: layout,
      label,
      description,
      icon: icon ? (
        <span className="doc-mark" data-icon={icon} aria-hidden />
      ) : (
        <icons.SectionIcon />
      ),
      keywords: `section banner callout ${keywords}`,
      preview: <SectionPreview color={color} icon={icon} />,
      run: () => wrapSelection(current, "banner", { color: color && ACCENTS[color], icon }),
    });
    const columns = canInsertLayout(current.state)
      ? Array.from({ length: MAX_COLUMNS - 1 }, (_, index): SlashItem => {
          const count = index + 2;
          return {
            id: `columns${count}`,
            group: layout,
            label: t("docEditor.columns", { count }),
            description: t("docEditor.columnsInfo"),
            icon: <icons.ColumnsIcon />,
            preview: <ColumnsPreview count={count} />,
            keywords: `cols columns layout ${count}`,
            onlyWhenSearched: count > 3,
            run: () => insertLayout(current, count),
          };
        })
      : [];
    const layouts = [
      {
        ...section(
          "section",
          t("docEditor.banner"),
          t("docEditor.bannerInfo"),
          "styled info note",
          "blue",
          "info",
        ),
        icon: <icons.SectionIcon />,
      },
      section("tip", t("docEditor.tip"), t("docEditor.tipInfo"), "tip idea", "green", "tip"),
      section(
        "warning",
        t("docEditor.warning"),
        t("docEditor.warningInfo"),
        "warning caution alert",
        "orange",
        "warning",
      ),
      section("card", t("docEditor.card"), t("docEditor.cardInfo"), "card box plain", null, null),
      ...columns,
      item(
        layout,
        "table",
        t("docEditor.table"),
        t("docEditor.tableInfo"),
        <TableViewIcon />,
        "table grid rows columns",
        () => {
          const cell = (type: "tableHeader" | "tableCell") =>
            nodes[type].create(null, nodes.paragraph.create());
          const row = (type: "tableHeader" | "tableCell") =>
            nodes.tableRow.create(null, [cell(type), cell(type), cell(type)]);
          insertBlock(
            current,
            nodes.table.create(null, [row("tableHeader"), row("tableCell"), row("tableCell")]),
          );
        },
      ),
    ];

    const content = t("docEditor.groupContent");
    const contents = [
      item(
        content,
        "image",
        t("docs.image"),
        t("docEditor.imageInfo"),
        <icons.ImageIcon />,
        "image picture photo upload",
        () => imageInput.current?.click(),
      ),
      item(
        content,
        "file",
        t("docEditor.file"),
        t("docEditor.fileInfo"),
        <icons.ClipIcon />,
        "file attachment upload pdf",
        () => fileInput.current?.click(),
      ),
      item(
        content,
        "divider",
        t("docEditor.divider"),
        t("docEditor.dividerInfo"),
        <icons.DividerIcon />,
        "divider line separator hr",
        () => insertBlock(current, nodes.horizontalRule.create()),
      ),
      item(
        content,
        "button",
        t("docEditor.button"),
        t("docEditor.buttonInfo"),
        <icons.ButtonIcon />,
        "button link cta",
        () =>
          insertBlock(
            current,
            nodes.docButton.create({ label: t("docEditor.button"), href: "" }),
          ),
      ),
      item(
        content,
        "contents",
        t("docEditor.tableOfContents"),
        t("docEditor.contentsInfo"),
        <icons.BulletsIcon />,
        "table of contents toc outline",
        () => insertBlock(current, nodes.tableOfContents.create()),
      ),
    ];

    const work = t("docEditor.groupLinks");
    const links = [
      item(
        work,
        "task",
        t("docEditor.mentionTask"),
        t("docEditor.mentionTaskInfo"),
        <CheckCircleIcon />,
        "task mention link",
        () => setPicking("task"),
      ),
      item(
        work,
        "page",
        t("docEditor.linkPage"),
        t("docEditor.linkPageInfo"),
        <icons.FileIcon />,
        "page doc document mention link",
        () => setPicking("page"),
      ),
    ];

    if (insideSyncedBlock) return [...text, ...layouts, ...contents, ...links];
    return [
      ...text,
      ...layouts,
      ...contents,
      item(
        content,
        "synced",
        t("docEditor.synced"),
        t("docEditor.syncedInfo"),
        <RefreshIcon />,
        "synced sync block reuse",
        () => void addSyncedBlock(null),
      ),
      ...links,
      item(
        work,
        "subpage",
        t("docEditor.newSubpage"),
        t("docEditor.newSubpageInfo"),
        <icons.SubpageIcon />,
        "subpage page new",
        () => void addSubpage(null),
      ),
    ];
  }

  const comment =
    onComment && editor
      ? () => {
          const { from, to } = editor.state.selection;
          const anchor = makeAnchor(editor.state, from, to);
          if (anchor) onComment(anchor);
        }
      : null;
  const slashKey = useRef<EditorHandlers["slashKey"]>(() => false);
  const openBlockMenu = useRef<() => boolean>(() => false);
  const focusToolbar = useRef<() => boolean>(() => false);
  handlers.current = {
    slashKey: (event) => slashKey.current(event),
    openBlockMenu: () => openBlockMenu.current(),
    focusToolbar: () => focusToolbar.current(),
    comment: () => {
      comment?.();
      return comment !== null;
    },
    openThread: (id) => onOpenThread?.(id),
  };

  if (!editor) return null;

  return (
    <div ref={shellRef} className="doc-shell" onFocus={onFocus} onBlur={onBlur}>
      <ReferencesProvider editor={editor}>
        <EditorContent editor={editor} className="doc-content" />
      </ReferencesProvider>
      <SelectionToolbar
        editor={editor}
        shellRef={shellRef}
        visible={focused}
        focusRef={focusToolbar}
        actions={{
          comment,
          createTask: () => setTaskText(saveSelection(editor)),
          createSubpage: insideSyncedBlock
            ? null
            : () => {
                const saved = saveSelection(editor);
                if (saved) void addSubpage(saved);
              },
        }}
      />
      {editable ? (
        <>
          <BlockHandles
            editor={editor}
            shellRef={shellRef}
            visible={focused}
            actions={blockActions}
            insideSyncedBlock={insideSyncedBlock}
            openRef={openBlockMenu}
          />
          <SlashMenu editor={editor} shellRef={shellRef} items={slashItems} keyRef={slashKey} />
          {uploading ? (
            <p className="m-0 mt-2 text-sm text-[var(--app-text-muted)]" role="status">
              {t("docEditor.uploading", { count: uploading })}
            </p>
          ) : null}
          <input
            ref={imageInput}
            type="file"
            hidden
            multiple
            accept="image/png,image/jpeg,image/gif,image/webp"
            onChange={(event) => {
              void insertFiles(Array.from(event.currentTarget.files ?? []));
              // So the same file can be chosen again.
              event.currentTarget.value = "";
            }}
          />
          <input
            ref={fileInput}
            type="file"
            hidden
            multiple
            onChange={(event) => {
              void insertFiles(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = "";
            }}
          />
          <TaskPickerModal
            opened={picking === "task"}
            onClose={() => setPicking(null)}
            onPick={(taskId) => {
              setPicking(null);
              addReference({ type: "taskReference", attrs: { taskId } }, null);
            }}
          />
          <PagePickerModal
            opened={picking === "page"}
            onClose={() => setPicking(null)}
            onPick={(page) => {
              setPicking(null);
              addReference({ type: "pageReference", attrs: { pageId: page.id } }, null);
            }}
          />
          <TaskFromTextModal
            text={taskText?.text ?? null}
            preferredBoardId={boardId}
            onClose={() => setTaskText(null)}
            onCreated={(taskId) => {
              addReference({ type: "taskReference", attrs: { taskId } }, taskText);
              setTaskText(null);
            }}
          />
        </>
      ) : null}
    </div>
  );
}
