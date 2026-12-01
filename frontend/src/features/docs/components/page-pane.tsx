import { Alert, Badge, Button, CloseButton, Group, Loader, Text } from "@mantine/core";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import Link from "@/components/link";
import { useAuth } from "@/features/auth/components/auth-provider";
import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { formatDateTime } from "@/lib/dates";
import { notifyApiError, notifySuccess } from "@/lib/notify";
import { useOpenTask } from "@/lib/use-open-task";

import { goTo, outline } from "../editor/collapse";
import {
  passageRange,
  placedThreads,
  type Passage,
  type PassageSection,
} from "../editor/passages";
import type { PassageAnchor } from "../editor/positions";
import { useDocComments, useLinkPageTask, usePageTasks } from "../hooks/use-docs";
import { useDocsBase } from "../hooks/use-docs-base";
import { useLiveSession } from "../hooks/use-live-session";
import { canComment, canEdit, type DocDetail, type DocPage } from "../types";
import { countWords, readingMinutes } from "../utils/doc-content";
import { draftStore } from "../utils/doc-drafts";
import type { LiveSession } from "../utils/live-session";
import { childPages, pageHref } from "../utils/page-tree";
import { CommentsPanel } from "./comments-panel";
import { CommentsSwitch, DocBar, PeopleHere } from "./doc-bar";
import { DocContext } from "./doc-context";
import { DocEditor } from "./doc-editor";
import { FileIcon, HistoryIcon } from "./doc-icons";
import { HistoryPanel, PreviousVersion } from "./history-panel";
import { PageHead } from "./page-head";
import { PageStylePanel } from "./page-style-panel";
import { SaveStatus } from "./save-status";
import { TaskPickerModal } from "./task-dialogs";
import { ToggleItem } from "./toggle-item";

type Panel = "comments" | "details" | "history" | "style";

const NEW_COMMENT = "new";
const NO_PASSAGES: Passage[] = [];
/** See `placedThreads`. */
type Placed = Record<string, PassageSection | null>;

/** One page of a document: its text, and everything about it. */
export function PagePane({
  doc,
  page,
  onShare,
  focusMode,
  onFocusMode,
  onClosed,
}: {
  doc: DocDetail;
  page: DocPage;
  onShare: () => void;
  focusMode: boolean;
  onFocusMode: (on: boolean) => void;
  /** The server closed the connection, so the page or the user's access has probably changed. */
  onClosed: () => void;
}) {
  const { session, state, retry } = useLiveSession(page.id);
  const { closed } = state;
  useEffect(() => {
    if (closed) onClosed();
  }, [closed, onClosed]);

  const [chosenPanel, setChosenPanel] = useState<Panel | null>(null);
  /** The earlier version shown in place of the page. */
  const [versionId, setVersionId] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [draftAnchor, setDraftAnchor] = useState<PassageAnchor | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  useOldDraft(page);

  const archived = doc.archived_at !== null;
  const mayComment = canComment(page.role) && !archived;
  // Once connected, the server says it as soon as it changes.
  const editable = (state.synced ? state.canEdit : page.can_edit) && !closed;
  const mayEdit = canEdit(page.role);

  // These can be taken away while their panel is open.
  const isAllowed = { comments: true, details: true, history: mayEdit, style: editable };
  const panel = chosenPanel && isAllowed[chosenPanel] ? chosenPanel : null;
  const shownVersionId = panel === "history" ? versionId : null;
  function setPanel(next: Panel | null) {
    setChosenPanel(next);
    // Without the history, the page shows its current version again.
    setVersionId(null);
  }
  const toggle = (name: Panel) => setPanel(panel === name ? null : name);

  const comments = useDocComments(page.id).data;
  const passages = useMemo<Passage[]>(() => {
    const threads = (comments ?? []).flatMap((comment) => {
      const { id, anchor_start: start, anchor_end: end, anchor_text: text } = comment;
      const isShown = !comment.resolved_at || id === activeId;
      return start && end && text && isShown
        ? [
            {
              id,
              anchor: { start, end, text },
              active: id === activeId,
              open: !comment.resolved_at,
            },
          ]
        : [];
    });
    const draft = draftAnchor
      ? [{ id: NEW_COMMENT, anchor: draftAnchor, active: true, open: false }]
      : [];
    return threads.length || draft.length ? [...threads, ...draft] : NO_PASSAGES;
  }, [activeId, comments, draftAnchor]);
  const placedKey = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current && !current.isDestroyed ? placedThreads(current.state) : "{}",
  });
  const placed = useMemo(
    () => new Map(Object.entries(JSON.parse(placedKey ?? "{}") as Placed)),
    [placedKey],
  );
  const openThreads = (comments ?? []).filter(
    (comment) => !comment.parent_comment_id && !comment.resolved_at,
  ).length;

  function showPassage(threadId: string) {
    setActiveId(threadId);
    const range = editor && !editor.isDestroyed ? passageRange(editor.state, threadId) : null;
    // Without moving the focus, so the keyboard stays in the comments.
    if (editor && range) goTo(editor, range.from, { focus: false });
  }

  const context = useMemo(
    () => ({
      docId: doc.id,
      pageId: page.id,
      boardId: doc.board_id,
      insideSyncedBlock: false,
      readOnly: false,
    }),
    [doc.board_id, doc.id, page.id],
  );
  const base = useDocsBase();
  const subpages = childPages(doc.pages, page.id);
  const { font, size, width } = page.style;
  const pageClass = `doc-page doc-font-${font ?? "sans"} doc-size-${size ?? "normal"} ${
    width === "full" ? "doc-full" : ""
  }`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DocBar
        doc={doc}
        onShare={onShare}
        badges={
          <>
            {!mayEdit && !archived ? (
              <Badge variant="light" color="gray">
                {page.role === "comment" ? t("docs.roleComment") : t("docs.roleView")}
              </Badge>
            ) : null}
            {page.is_protected || doc.is_protected ? (
              <Badge
                variant="light"
                color="yellow"
                styles={{ label: { color: "var(--app-text)" } }}
              >
                🔒 {doc.is_protected ? t("docs.docProtected") : t("docs.pageProtected")}
              </Badge>
            ) : null}
          </>
        }
        end={
          <CommentsSwitch
            count={openThreads}
            checked={panel === "comments"}
            onChange={() => toggle("comments")}
          />
        }
        menuItems={
          <>
            {editable ? (
              <ToggleItem active={panel === "style"} onClick={() => toggle("style")}>
                {t("docs.pageStyle")}
              </ToggleItem>
            ) : null}
            <ToggleItem active={panel === "details"} onClick={() => toggle("details")}>
              {t("docs.details")}
            </ToggleItem>
            <ToggleItem active={focusMode} onClick={() => onFocusMode(!focusMode)}>
              {t("docs.focusMode")}
            </ToggleItem>
          </>
        }
      >
        <PeopleHere state={state} />
        <SaveStatus state={state} onRetry={retry} />
        {focusMode ? (
          <Button variant="default" onClick={() => onFocusMode(false)}>
            {t("docs.leaveFocus")}
          </Button>
        ) : null}
        {mayEdit ? (
          <Button
            variant={panel === "history" ? "light" : "default"}
            className="doc-bar-button"
            leftSection={<HistoryIcon />}
            aria-label={t("docs.history")}
            aria-pressed={panel === "history"}
            onClick={() => toggle("history")}
          >
            {t("docs.history")}
          </Button>
        ) : null}
      </DocBar>

      <div className="flex min-h-0 flex-1">
        {shownVersionId ? (
          <div className="min-w-0 flex-1 overflow-y-auto">
            <article className={`${pageClass} doc-old-version`}>
              <DocContext.Provider value={context}>
                <PreviousVersion
                  key={shownVersionId}
                  page={page}
                  revisionId={shownVersionId}
                  canRestore={editable}
                  onClose={() => setVersionId(null)}
                />
              </DocContext.Provider>
            </article>
          </div>
        ) : null}
        {/* Only hidden, so live editing goes on. */}
        <div
          className={`min-w-0 flex-1 overflow-y-auto ${shownVersionId ? "hidden" : ""}`}
          data-page-scroll
        >
          <article className={pageClass}>
            {archived ? (
              <Alert color="gray" mb="md">
                {t("docs.archivedNotice")}
              </Alert>
            ) : null}
            {state.synced ? (
              <DocContext.Provider value={context}>
                <PageHead page={page} session={session} editable={editable} />
                <DocEditor
                  session={session}
                  editable={editable}
                  label={t("docs.pageText")}
                  passages={passages}
                  onEditor={setEditor}
                  onOpenThread={(id) => {
                    if (id === NEW_COMMENT) return;
                    setActiveId(id);
                    setPanel("comments");
                  }}
                  onComment={
                    mayComment
                      ? (anchor) => {
                          setDraftAnchor(anchor);
                          setActiveId(null);
                          setPanel("comments");
                        }
                      : null
                  }
                />
              </DocContext.Provider>
            ) : closed ? null : (
              <Group justify="center" py="xl">
                <Loader aria-label={t("docs.statusConnecting")} />
              </Group>
            )}
            {subpages.length ? (
              <nav aria-label={t("docs.subpages")} className="doc-subpages">
                <h3 className="m-0 text-sm font-semibold text-[var(--app-text-muted)]">
                  {t("docs.subpages")}
                </h3>
                <ul className="m-0 mt-2 grid list-none gap-2 p-0 sm:grid-cols-2">
                  {subpages.map((item) => (
                    <li key={item.id} className="min-w-0">
                      <Link
                        href={pageHref(doc.id, item.id, base)}
                        className="block truncate rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-sm text-[var(--app-text)] hover:border-[var(--app-primary)]"
                      >
                        {item.icon ?? <FileIcon className="inline-block align-[-0.15em]" />}{" "}
                        {item.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
          </article>
        </div>

        {panel === "comments" ? (
          <SidePanel title={t("docs.comments")} onClose={() => setPanel(null)}>
            <CommentsPanel
              docId={doc.id}
              pageId={page.id}
              canComment={mayComment}
              draftAnchor={draftAnchor}
              onDraftEnd={(threadId) => {
                setDraftAnchor(null);
                if (threadId) setActiveId(threadId);
              }}
              activeId={activeId}
              onActivate={showPassage}
              placed={placed}
            />
          </SidePanel>
        ) : null}
        {panel === "details" ? (
          <SidePanel title={t("docs.details")} onClose={() => setPanel(null)}>
            <PageDetails doc={doc} page={page} session={session} editor={editor} editable={editable} />
          </SidePanel>
        ) : null}
        {panel === "style" ? (
          <SidePanel title={t("docs.pageStyle")} onClose={() => setPanel(null)}>
            <PageStylePanel page={page} pageIds={doc.pages.map((item) => item.id)} />
          </SidePanel>
        ) : null}
        {panel === "history" ? (
          <SidePanel title={t("docs.versionHistory")} onClose={() => setPanel(null)}>
            <HistoryPanel page={page} selectedId={versionId} onSelect={setVersionId} />
          </SidePanel>
        ) : null}
      </div>
    </div>
  );
}

/** Beside the page, or over the bottom of it on small screens, so the page can still be used. */
function SidePanel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside
      className="doc-panel"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="m-0 text-base font-semibold">{title}</h2>
        <CloseButton aria-label={t("docs.closePanel", { title })} onClick={onClose} />
      </div>
      {children}
    </aside>
  );
}

const wordCounts = new WeakMap<object, number>();

function PageDetails({
  doc,
  page,
  session,
  editor,
  editable,
}: {
  doc: DocDetail;
  page: DocPage;
  session: LiveSession;
  editor: Editor | null;
  editable: boolean;
}) {
  const facts = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (!current || current.isDestroyed) return { words: 0, headings: [] };
      const content = current.state.doc;
      // Only counted again when the text changes, not when the cursor moves.
      let words = wordCounts.get(content);
      if (words === undefined) {
        words = countWords(content.textBetween(0, content.content.size, "\n", " "));
        wordCounts.set(content, words);
      }
      return { words, headings: outline(content).map(({ text, level }) => ({ text, level })) };
    },
  });
  const { words, headings } = facts ?? { words: 0, headings: [] };

  return (
    <div className="space-y-5 text-sm">
      <section>
        <h3 className="doc-panel-heading">{t("docs.outline")}</h3>
        {headings.length ? (
          <ul className="m-0 list-none p-0">
            {headings.map((heading, index) => (
              <li key={index} style={{ paddingLeft: `${(heading.level - 1) * 0.8}rem` }}>
                <button
                  type="button"
                  className="w-full break-words rounded px-1 py-1 text-left hover:bg-[var(--app-surface-muted)]"
                  onClick={() => {
                    if (!editor || editor.isDestroyed) return;
                    const target = outline(editor.state.doc)[index];
                    if (target) goTo(editor, target.pos + 1);
                  }}
                >
                  {heading.text}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Text size="sm" c="dimmed">
            {t("docEditor.noHeadings")}
          </Text>
        )}
      </section>
      <LinkedTasks page={page} session={session} editable={editable} />
      <section>
        <h3 className="doc-panel-heading">{t("docs.about")}</h3>
        <dl className="m-0 space-y-1">
          <Fact name={t("docs.words")} value={String(words)} />
          <Fact
            name={t("docs.readingTime")}
            value={t("docs.minutes", { count: readingMinutes(words) })}
          />
          <Fact name={t("docs.author")} value={page.author_name ?? t("docs.deletedUser")} />
          <Fact
            name={t("docs.contributors")}
            value={page.contributors.map((person) => person.display_name).join(", ") || "–"}
          />
          <Fact name={t("docs.created")} value={formatDateTime(page.created_at)} />
          <Fact name={t("docs.lastEdited")} value={formatDateTime(page.updated_at)} />
          <Fact name={t("docs.document")} value={doc.title} />
        </dl>
      </section>
    </div>
  );
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex gap-3">
      <dt className="w-28 shrink-0 text-[var(--app-text-muted)]">{name}</dt>
      <dd className="m-0 min-w-0 break-words">{value}</dd>
    </div>
  );
}

/** The tasks mentioned in the text, and the ones linked by hand. */
function LinkedTasks({
  page,
  session,
  editable,
}: {
  page: DocPage;
  session: LiveSession;
  editable: boolean;
}) {
  const { data: tasks, isError, isLoading, refetch } = usePageTasks(page.id);
  const link = useLinkPageTask();
  const openTask = useOpenTask();
  const [picking, setPicking] = useState(false);
  const change = (taskId: string, linked: boolean) =>
    link.mutate(
      { pageId: page.id, taskId, linked },
      { onError: (error) => notifyApiError(error, t("docs.couldNotLinkTask")) },
    );

  return (
    <section>
      <h3 className="doc-panel-heading">{t("docs.linkedTasks")}</h3>
      {isLoading ? <Loader size="xs" /> : null}
      {isError ? (
        <Group gap="xs" role="alert">
          <Text size="sm">{t("docs.couldNotLoadTasks")}</Text>
          <Button size="compact-xs" variant="light" onClick={() => void refetch()}>
            {t("common.retry")}
          </Button>
        </Group>
      ) : null}
      {tasks && !tasks.length ? (
        <Text size="sm" c="dimmed">
          {t("docs.noLinkedTasks")}
        </Text>
      ) : null}
      <ul className="m-0 list-none space-y-1 p-0">
        {(tasks ?? []).map((task) => (
          <li key={task.id} className="flex items-start gap-1">
            <button
              type="button"
              className="min-w-0 flex-1 rounded px-1 py-1 text-left hover:bg-[var(--app-surface-muted)]"
              onClick={() => openTask(task.board_id, task.id)}
            >
              <span className={`block break-words ${task.is_done ? "line-through" : ""}`}>
                {task.title}
              </span>
              <span className="block text-xs text-[var(--app-text-muted)]">
                {task.status_name}
                {task.mentioned ? ` · ${t("docs.mentionedInText")}` : ""}
              </span>
            </button>
            {task.linked && editable ? (
              <CloseButton
                size="sm"
                aria-label={t("docs.unlinkTask", { title: task.title })}
                disabled={link.isPending}
                onClick={() => change(task.id, false)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {editable ? (
        <Button size="compact-sm" variant="light" mt="xs" onClick={() => setPicking(true)}>
          {t("docs.linkTask")}
        </Button>
      ) : null}
      <TaskPickerModal
        opened={picking}
        onClose={() => setPicking(false)}
        onPick={(taskId) => {
          setPicking(false);
          change(taskId, true);
          void session.flush();
        }}
      />
    </section>
  );
}

/** Edits kept by the app before live editing go in the page's history, so none are lost. */
function useOldDraft(page: DocPage) {
  const { user } = useAuth();
  const userId = user?.id ?? "";
  const started = useRef(false);
  const { id, title, content, can_edit: mayKeep } = page;

  useEffect(() => {
    const drafts = draftStore(userId);
    const old = mayKeep && !started.current ? drafts.readOld(id) : null;
    if (!old) return;
    started.current = true;
    apiClient
      .keepDocConflictCopy(id, {
        title: old.title?.trim() || title,
        content: old.content === undefined ? content : old.content,
      })
      .then(() => {
        drafts.clearOld(id);
        notifySuccess(t("docs.oldDraftKept"));
      })
      .catch((error: unknown) => {
        // Still in this browser. It tries again the next time the page opens.
        notifyApiError(error, t("docs.couldNotKeepOldDraft"));
      });
  }, [content, id, mayKeep, title, userId]);
}
