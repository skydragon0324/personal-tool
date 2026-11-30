import { Alert, Button, FileButton, Group, Menu, Text } from "@mantine/core";
import { useEditorState, type Editor } from "@tiptap/react";
import { useCallback, useRef, useState } from "react";

import type { TiptapJSON } from "@/features/board/types";
import { TaskRichTextEditor } from "@/features/tasks/components/task-rich-text-editor";
import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { notifyApiError } from "@/lib/notify";

import { usePageSession } from "../hooks/use-page-session";
import type { DocPage } from "../types";
import {
  DOC_EXTENSIONS,
  insertTaskReference,
  selectedText,
  type TextAnchor,
} from "../utils/doc-extensions";
import type { PageSession, PageSessionState } from "../utils/page-session";
import { PageContent } from "./page-content";
import { TaskFromTextModal, TaskPickerModal } from "./task-dialogs";
import { TaskReferencesProvider } from "./task-reference";

const IMAGE_TYPES = "image/png,image/jpeg,image/gif,image/webp";

/** Edits a page. Everything is saved automatically by its `PageSession`. */
export function PageEditor({ page, boardId }: { page: DocPage; boardId: string | null }) {
  const [session, state] = usePageSession(page);

  return (
    <div className="space-y-3">
      <SaveStatusBar session={session} state={state} />
      {state.status === "conflict" ? <ConflictPanel session={session} state={state} /> : null}
      <input
        aria-label={t("docs.pageTitle")}
        placeholder={t("docs.pageTitle")}
        value={state.title}
        maxLength={160}
        readOnly={state.resolving}
        onChange={(event) => session.edit({ title: event.currentTarget.value })}
        onBlur={() => {
          // A page always needs a title, so go back to the last one.
          if (!state.title.trim()) session.edit({ title: session.savedTitle });
        }}
        className="w-full border-0 bg-transparent p-0 font-display text-3xl font-semibold text-[var(--app-text)] outline-none placeholder:text-[var(--app-text-muted)] focus-visible:underline focus-visible:decoration-[var(--app-primary)] focus-visible:decoration-2 focus-visible:underline-offset-8"
      />
      <TaskReferencesProvider content={state.content}>
        {/* A new key starts the editor again, with new content and an empty undo history, so Undo
            can never bring back the version from before someone else's change. */}
        <BodyEditor
          key={`${page.id}-${state.seed}`}
          docId={page.doc_id}
          boardId={boardId}
          initial={state.content}
          editable={!state.resolving}
          session={session}
        />
      </TaskReferencesProvider>
    </div>
  );
}

function SaveStatusBar({ session, state }: { session: PageSession; state: PageSessionState }) {
  const { status, error } = state;
  const failed = status === "failed";
  const text = {
    saved: t("docs.statusSaved"),
    unsaved: t("docs.statusUnsaved"),
    saving: t("common.saving"),
    failed: t("docs.statusFailed"),
    conflict: t("docs.statusConflict"),
  }[status];

  return (
    <div className="sticky top-0 z-10 flex min-h-9 flex-wrap items-center gap-2 bg-[var(--app-bg)] py-1 text-sm">
      <span
        role={failed ? "alert" : "status"}
        className={
          failed || status === "conflict"
            ? "font-medium text-rose-700 dark:text-rose-300"
            : "text-[var(--app-text-muted)]"
        }
      >
        {text}
        {failed && error instanceof Error ? ` ${error.message}` : ""}
      </span>
      {failed ? (
        <Button size="compact-sm" variant="light" onClick={() => void session.save()}>
          {t("common.retry")}
        </Button>
      ) : null}
    </div>
  );
}

/** Both versions changed. Whichever the user chooses, the other stays in the page's history. */
function ConflictPanel({ session, state }: { session: PageSession; state: PageSessionState }) {
  const [showSaved, setShowSaved] = useState(false);
  const { remote, resolving, error } = state;
  if (!remote) return null;

  return (
    <Alert
      color="yellow"
      title={t("docs.conflictTitle")}
      role="alert"
      // Yellow text is too hard to read.
      styles={{ title: { color: "var(--app-text)" } }}
    >
      <Text size="sm">
        {remote.updated_by_name
          ? t("docs.conflictBodyBy", { name: remote.updated_by_name })
          : t("docs.conflictBody")}
      </Text>
      <Group gap="xs" mt="sm">
        <Button size="xs" loading={resolving} onClick={() => void session.keepMine()}>
          {t("docs.keepMine")}
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={resolving}
          onClick={() => void session.useSaved()}
        >
          {t("docs.useSaved")}
        </Button>
        <Button
          size="xs"
          variant="subtle"
          aria-expanded={showSaved}
          onClick={() => setShowSaved((current) => !current)}
        >
          {showSaved ? t("docs.hideSaved") : t("docs.showSaved")}
        </Button>
      </Group>
      {error ? (
        <Text size="sm" c="red" mt="xs" role="alert">
          {t("docs.conflictFailed")} {error instanceof Error ? error.message : ""}
        </Text>
      ) : null}
      {showSaved ? (
        <div className="mt-3 max-h-96 overflow-y-auto rounded-md bg-[var(--app-surface)] p-3">
          <h3 className="m-0 mb-2 font-display text-lg font-semibold">{remote.title}</h3>
          <PageContent key={remote.version} content={remote.content} />
        </div>
      ) : null}
    </Alert>
  );
}

function BodyEditor({
  docId,
  boardId,
  initial,
  editable,
  session,
}: {
  docId: string;
  boardId: string | null;
  initial: TiptapJSON | null;
  editable: boolean;
  session: PageSession;
}) {
  // The editor keeps its own content. Passing each change back in would make it compare everything.
  const [content] = useState(initial);
  const editorRef = useRef<Editor | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [picking, setPicking] = useState(false);
  const [anchor, setAnchor] = useState<TextAnchor | null>(null);
  const [uploading, setUploading] = useState(0);

  const onEditorReady = useCallback((ready: Editor | null) => {
    editorRef.current = ready;
    setEditor(ready);
  }, []);

  async function insertImages(files: File[]) {
    setUploading((count) => count + files.length);
    for (const file of files) {
      try {
        const image = await apiClient.uploadDocImage(docId, file);
        const current = editorRef.current;
        if (current && !current.isDestroyed) {
          current
            .chain()
            .focus()
            .setImage({
              src: image.download_url,
              alt: image.original_name.replace(/\.[^.]+$/, ""),
            })
            .run();
        }
      } catch (error) {
        notifyApiError(error, t("docs.couldNotUpload"));
      } finally {
        setUploading((count) => count - 1);
      }
    }
  }

  function addReference(taskId: string, at: TextAnchor | null) {
    const current = editorRef.current;
    if (!current || current.isDestroyed) return;
    insertTaskReference(current, taskId, at);
    // Save now, so the task's details list this page straight away.
    void session.flush();
  }

  return (
    <>
      <div className="doc-editor">
        <TaskRichTextEditor
          value={content}
          onChange={(value) => session.edit({ content: value })}
          placeholder={t("docs.writeHere")}
          extraExtensions={DOC_EXTENSIONS}
          editable={editable}
          onEditorReady={onEditorReady}
          onImageFiles={(files) => void insertImages(files)}
          extraToolbar={
            <>
              <TableMenu editor={editor} />
              <FileButton
                accept={IMAGE_TYPES}
                multiple
                onChange={(files) => void insertImages(files)}
              >
                {(props) => (
                  <Button {...props} size="xs" variant="default" loading={uploading > 0}>
                    {t("docs.image")}
                  </Button>
                )}
              </FileButton>
              <Button size="xs" variant="default" onClick={() => setPicking(true)}>
                {t("docs.linkTask")}
              </Button>
              <TaskFromTextButton editor={editor} onClick={setAnchor} />
            </>
          }
        />
      </div>
      <TaskPickerModal
        opened={picking}
        onClose={() => setPicking(false)}
        onPick={(taskId) => {
          setPicking(false);
          addReference(taskId, null);
        }}
      />
      <TaskFromTextModal
        text={anchor?.text ?? null}
        preferredBoardId={boardId}
        onClose={() => setAnchor(null)}
        onCreated={(taskId) => {
          addReference(taskId, anchor);
          setAnchor(null);
        }}
      />
    </>
  );
}

// The toolbar is made outside the editor, so these follow the editor's state themselves.

function TaskFromTextButton({
  editor,
  onClick,
}: {
  editor: Editor | null;
  onClick: (anchor: TextAnchor | null) => void;
}) {
  const hasText = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      Boolean(current && !current.isDestroyed && selectedText(current)),
  });
  return (
    <Button
      size="xs"
      variant="default"
      disabled={!hasText}
      // Keep the text selected while the button is pressed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => editor && onClick(selectedText(editor))}
    >
      {t("docs.taskFromText")}
    </Button>
  );
}

function TableMenu({ editor }: { editor: Editor | null }) {
  const inTable = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      Boolean(current && !current.isDestroyed && current.isActive("table")),
  });
  if (!editor || editor.isDestroyed) return null;
  const chain = () => editor.chain().focus();
  return (
    <Menu shadow="md" position="bottom-start" withinPortal>
      <Menu.Target>
        <Button size="xs" variant="default">
          {t("docs.table")}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {inTable ? (
          <>
            <Menu.Item onClick={() => chain().addRowBefore().run()}>{t("docs.rowAbove")}</Menu.Item>
            <Menu.Item onClick={() => chain().addRowAfter().run()}>{t("docs.rowBelow")}</Menu.Item>
            <Menu.Item onClick={() => chain().deleteRow().run()}>{t("docs.deleteRow")}</Menu.Item>
            <Menu.Divider />
            <Menu.Item onClick={() => chain().addColumnBefore().run()}>
              {t("docs.columnBefore")}
            </Menu.Item>
            <Menu.Item onClick={() => chain().addColumnAfter().run()}>
              {t("docs.columnAfter")}
            </Menu.Item>
            <Menu.Item onClick={() => chain().deleteColumn().run()}>
              {t("docs.deleteColumn")}
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item onClick={() => chain().toggleHeaderRow().run()}>
              {t("docs.toggleHeader")}
            </Menu.Item>
            <Menu.Item color="red" onClick={() => chain().deleteTable().run()}>
              {t("docs.deleteTable")}
            </Menu.Item>
          </>
        ) : (
          <Menu.Item
            onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
          >
            {t("docs.insertTable")}
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
