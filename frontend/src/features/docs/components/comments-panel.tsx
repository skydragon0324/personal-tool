import { Badge, Button, Group, Loader, Select, Text, Textarea } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { formatDateTime, formatTimeAgo } from "@/lib/dates";
import { notifyApiError } from "@/lib/notify";

import { docKeys } from "../api/doc-queries";
import type { PassageSection } from "../editor/passages";
import type { PassageAnchor } from "../editor/positions";
import { useDocComments, useDocPeople } from "../hooks/use-docs";
import type { DocComment } from "../types";
import {
  insertMention,
  matchingPeople,
  mentionedIds,
  mentionQueryAt,
  splitMentions,
  type Mentionable,
} from "../utils/mentions";
import { PersonAvatar } from "./person-avatar";

/** A page's comment threads. Some are about a passage in the text. */
export function CommentsPanel({
  docId,
  pageId,
  canComment,
  draftAnchor,
  onDraftEnd,
  activeId,
  onActivate,
  placed,
}: {
  docId: string;
  pageId: string;
  /** False for people with view access, and for archived documents. */
  canComment: boolean;
  /** The passage that a new comment is about. */
  draftAnchor: PassageAnchor | null;
  /** The new comment was added, with its id, or it will not be about the passage after all. */
  onDraftEnd: (threadId: string | null) => void;
  /** The thread that is shown in the text. */
  activeId: string | null;
  /** Shows a thread's passage in the text. */
  onActivate: (threadId: string) => void;
  /** The threads whose passage is still in the text, and the section each one is in. */
  placed: ReadonlyMap<string, PassageSection | null>;
}) {
  const queryClient = useQueryClient();
  const commentsQuery = useDocComments(pageId);
  const peopleQuery = useDocPeople(docId, canComment);
  const [showResolved, setShowResolved] = useState(false);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: docKeys.comments(pageId) });

  const update = useMutation({
    mutationFn: ({
      id,
      ...changes
    }: { id: string } & Parameters<typeof apiClient.updateDocComment>[1]) =>
      apiClient.updateDocComment(id, changes),
    onSuccess: refresh,
    onError: (error) => notifyApiError(error, t("docs.couldNotUpdateComment")),
  });

  const people = useMemo<Mentionable[]>(
    () =>
      (peopleQuery.data?.people ?? []).map((person) => ({
        id: person.user_id,
        display_name: person.display_name,
      })),
    [peopleQuery.data],
  );
  // Someone who can only view could not reply or resolve it.
  const assignable = useMemo<Mentionable[]>(
    () =>
      (peopleQuery.data?.people ?? [])
        .filter((person) => person.role !== "view")
        .map((person) => ({ id: person.user_id, display_name: person.display_name })),
    [peopleQuery.data],
  );
  const comments = commentsQuery.data ?? [];
  const threads = comments.filter((comment) => !comment.parent_comment_id);
  const resolvedCount = threads.filter((thread) => thread.resolved_at).length;
  const shown = threads.filter(
    (thread) => showResolved || !thread.resolved_at || thread.id === activeId,
  );

  // After a click on a passage, show its thread.
  const listRef = useRef<HTMLUListElement>(null);
  const isLoaded = commentsQuery.isSuccess;
  useEffect(() => {
    if (!activeId || !isLoaded) return;
    listRef.current
      ?.querySelector(`[data-thread-card="${activeId}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, isLoaded]);

  async function send(
    body: string,
    parentId: string | null,
    mentions: string[],
    assigneeId: string | null,
  ): Promise<boolean> {
    const anchor = parentId === null ? draftAnchor : null;
    try {
      const comment = await apiClient.createDocComment(pageId, {
        body,
        parent_comment_id: parentId,
        mention_user_ids: mentions,
        ...(anchor ? { anchor } : {}),
        ...(assigneeId ? { assignee_user_id: assigneeId } : {}),
      });
      // Wait for the new thread, so its passage stays highlighted.
      await refresh();
      if (anchor) onDraftEnd(comment.id);
    } catch (error) {
      notifyApiError(error, t("docs.couldNotComment"));
      return false;
    }
    return true;
  }

  return (
    <div className="space-y-4">
      {canComment ? (
        <>
          {draftAnchor ? (
            <Quote text={draftAnchor.text}>
              <Button size="compact-xs" variant="subtle" onClick={() => onDraftEnd(null)}>
                {t("common.cancel")}
              </Button>
            </Quote>
          ) : null}
          <CommentForm
            // A new passage starts a new comment.
            key={draftAnchor?.start ?? "page"}
            label={draftAnchor ? t("docs.newPassageComment") : t("docs.newComment")}
            submitLabel={t("docs.comment")}
            people={people}
            autoFocus={draftAnchor !== null}
            assignable={assignable}
            onSubmit={(body, mentions, assigneeId) => send(body, null, mentions, assigneeId)}
          />
        </>
      ) : null}
      {resolvedCount ? (
        <Button
          size="compact-sm"
          variant="subtle"
          aria-pressed={showResolved}
          onClick={() => setShowResolved((current) => !current)}
        >
          {showResolved
            ? t("docs.hideResolved")
            : t("docs.showResolved", { count: resolvedCount })}
        </Button>
      ) : null}
      {commentsQuery.isLoading ? <Loader size="sm" /> : null}
      {commentsQuery.isError ? (
        <div role="alert">
          <Text size="sm">{t("docs.couldNotLoadComments")}</Text>
          <Button
            size="xs"
            variant="light"
            mt="xs"
            onClick={() => void commentsQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {commentsQuery.isSuccess && !shown.length ? (
        <Text size="sm" c="dimmed">
          {t("docs.noComments")}
        </Text>
      ) : null}
      <ul ref={listRef} className="m-0 list-none space-y-4 p-0">
        {shown.map((thread) => (
          <li
            key={thread.id}
            data-thread-card={thread.id}
            className={`space-y-3 rounded-xl border bg-[var(--app-surface)] p-3 ${
              thread.id === activeId
                ? "border-[var(--app-primary)]"
                : "border-[var(--app-border)]"
            }`}
          >
            <SectionChip section={placed.get(thread.id)} onClick={() => onActivate(thread.id)} />
            {thread.anchor_text ? (
              <Quote text={thread.anchor_text}>
                {thread.resolved_at && thread.id !== activeId ? null : placed.has(thread.id) ? (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    onClick={() => onActivate(thread.id)}
                  >
                    {t("docs.showPassage")}
                  </Button>
                ) : (
                  <span className="text-xs text-[var(--app-text-muted)]">
                    {t("docs.passageChanged")}
                  </span>
                )}
              </Quote>
            ) : null}
            {thread.resolved_at ? (
              <Badge color="green" variant="light">
                {thread.resolved_by_name
                  ? t("docs.resolvedBy", { name: thread.resolved_by_name })
                  : t("docs.resolved")}
              </Badge>
            ) : null}
            <CommentBody comment={thread} />
            {comments
              .filter((reply) => reply.parent_comment_id === thread.id)
              .map((reply) => (
                <div
                  key={reply.id}
                  className="border-0 border-l-2 border-solid border-[var(--app-border)] pl-3"
                >
                  <CommentBody comment={reply} />
                </div>
              ))}
            {canComment ? (
              <>
                {replyingTo === thread.id ? (
                  <CommentForm
                    label={t("docs.replyTo", {
                      name: thread.author?.display_name ?? t("docs.deletedUser"),
                    })}
                    submitLabel={t("docs.sendReply")}
                    people={people}
                    autoFocus
                    onCancel={() => setReplyingTo(null)}
                    onSubmit={async (body, mentions) => {
                      const sent = await send(body, thread.id, mentions, null);
                      // Another reply may have been started in the meantime.
                      if (sent) setReplyingTo((id) => (id === thread.id ? null : id));
                      return sent;
                    }}
                  />
                ) : null}
                <Group gap="xs">
                  {replyingTo === thread.id ? null : (
                    <Button
                      size="compact-sm"
                      variant="outline"
                      onClick={() => setReplyingTo(thread.id)}
                    >
                      {t("docs.reply")}
                    </Button>
                  )}
                  <Button
                    size="compact-sm"
                    variant="default"
                    disabled={update.isPending}
                    onClick={() => update.mutate({ id: thread.id, resolved: !thread.resolved_at })}
                  >
                    {thread.resolved_at ? t("docs.reopen") : t("docs.resolve")}
                  </Button>
                  <AssigneeSelect
                    people={
                      // They may have lost their access since.
                      thread.assignee &&
                      !assignable.some((item) => item.id === thread.assignee?.id)
                        ? [...assignable, thread.assignee]
                        : assignable
                    }
                    value={thread.assignee?.id ?? null}
                    disabled={update.isPending}
                    onChange={(assigneeId) =>
                      update.mutate({ id: thread.id, assignee_user_id: assigneeId })
                    }
                  />
                </Group>
              </>
            ) : thread.assignee ? (
              <Text size="xs" c="dimmed">
                {t("docs.assignedTo", { name: thread.assignee.display_name })}
              </Text>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The section a thread is in. */
function SectionChip({
  section,
  onClick,
}: {
  section: PassageSection | null | undefined;
  onClick: () => void;
}) {
  if (!section) return null;
  return (
    <button type="button" className="doc-section-chip" onClick={onClick}>
      {section.icon ? (
        <span aria-hidden className="doc-mark" data-icon={section.icon} />
      ) : null}
      <span className="truncate">{section.title}</span>
    </button>
  );
}

/** The text a thread is about. */
function Quote({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="border-0 border-l-2 border-solid border-amber-400 pl-2">
      <p className="m-0 line-clamp-3 whitespace-pre-wrap break-words text-xs italic text-[var(--app-text-muted)]">
        {text}
      </p>
      {children}
    </div>
  );
}

function AssigneeSelect({
  people,
  value,
  disabled,
  onChange,
}: {
  people: Mentionable[];
  value: string | null;
  disabled?: boolean;
  onChange: (id: string | null) => void;
}) {
  return (
    <Select
      size="xs"
      aria-label={t("docs.assignee")}
      placeholder={t("docs.assign")}
      data={people.map((person) => ({ value: person.id, label: person.display_name }))}
      value={value}
      onChange={onChange}
      disabled={disabled}
      clearable
      searchable
      className="min-w-0 flex-1 basis-36"
    />
  );
}

function CommentBody({ comment }: { comment: DocComment }) {
  const name = comment.author?.display_name ?? t("docs.deletedUser");
  return (
    <div>
      <div className="flex items-center gap-2">
        <PersonAvatar name={name} id={comment.author?.id} />
        <p className="m-0 min-w-0 flex-1 break-words text-sm font-semibold text-[var(--app-text)]">
          {name}
        </p>
        <time
          dateTime={comment.created_at}
          title={formatDateTime(comment.created_at)}
          className="shrink-0 text-xs text-[var(--app-text-muted)]"
        >
          {formatTimeAgo(comment.created_at, "narrow")}
        </time>
      </div>
      <p className="m-0 mt-1 whitespace-pre-wrap break-words text-sm text-[var(--app-text)]">
        {splitMentions(comment.body, comment.mentions).map((part, index) =>
          part.mention ? (
            <span key={index} className="font-medium text-[var(--app-primary)]">
              {part.text}
            </span>
          ) : (
            part.text
          ),
        )}
      </p>
    </div>
  );
}

/** Typing @ suggests people who can open the document. */
function CommentForm({
  label,
  submitLabel,
  people,
  autoFocus = false,
  assignable,
  onCancel,
  onSubmit,
}: {
  label: string;
  submitLabel: string;
  people: Mentionable[];
  autoFocus?: boolean;
  /** Who it can be assigned to. Leave out for replies, which cannot be assigned. */
  assignable?: Mentionable[];
  /** For a form that can be closed again. */
  onCancel?: () => void;
  /** Returns false if it was not sent, so the text is kept. */
  onSubmit: (
    body: string,
    mentionIds: string[],
    assigneeId: string | null,
  ) => Promise<boolean>;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState("");
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<Mentionable[]>([]);
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);
  const query = mentionQueryAt(body, cursor);
  const suggestions = query ? matchingPeople(people, query.text).slice(0, 6) : [];

  // Put the cursor after a new mention before anything else can be typed, or fast typing would end
  // up in the wrong place.
  const pendingCursor = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingCursor.current === null) return;
    inputRef.current?.focus();
    inputRef.current?.setSelectionRange(pendingCursor.current, pendingCursor.current);
    pendingCursor.current = null;
  });

  function pick(person: Mentionable) {
    if (!query) return;
    const next = insertMention(body, cursor, query, person.display_name);
    setBody(next.body);
    setCursor(next.cursor);
    setPicked((current) => [...current.filter((item) => item.id !== person.id), person]);
    pendingCursor.current = next.cursor;
  }

  async function submit() {
    const trimmed = body.trim();
    if (!trimmed || sending) return;
    setSending(true);
    const sent = await onSubmit(trimmed, mentionedIds(trimmed, picked), assigneeId);
    setSending(false);
    if (!sent) return;
    setBody("");
    setPicked([]);
    setAssigneeId(null);
    setCursor(0);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        ref={inputRef}
        aria-label={label}
        placeholder={label}
        description={t("docs.mentionHint")}
        inputWrapperOrder={["label", "input", "description", "error"]}
        value={body}
        onChange={(event) => {
          setBody(event.currentTarget.value);
          setCursor(event.currentTarget.selectionStart);
        }}
        onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
        readOnly={sending}
        autosize
        minRows={1}
        maxRows={8}
        maxLength={5000}
      />
      {suggestions.length ? (
        <Group gap={4} mt={4} role="group" aria-label={t("docs.mentionPeople")}>
          {suggestions.map((person) => (
            <Button
              key={person.id}
              size="compact-xs"
              variant="light"
              onClick={() => pick(person)}
            >
              @{person.display_name}
            </Button>
          ))}
        </Group>
      ) : null}
      {body.trim() || onCancel ? (
        <Group gap="xs" mt={6}>
          <Button type="submit" size="xs" loading={sending} disabled={!body.trim()}>
            {submitLabel}
          </Button>
          {onCancel ? (
            <Button size="xs" variant="subtle" disabled={sending} onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          ) : null}
          {assignable ? (
            <AssigneeSelect
              people={assignable}
              value={assigneeId}
              disabled={sending}
              onChange={setAssigneeId}
            />
          ) : null}
        </Group>
      ) : null}
    </form>
  );
}
