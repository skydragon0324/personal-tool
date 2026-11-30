import { Badge, Button, Group, Loader, Text, Textarea } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { t } from "@/i18n";
import { apiClient } from "@/lib/api-client";
import { formatDateTime } from "@/lib/dates";
import { notifyApiError } from "@/lib/notify";

import { docKeys } from "../api/doc-queries";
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

/** A page's comment threads. */
export function CommentsPanel({
  docId,
  pageId,
  canComment,
}: {
  docId: string;
  pageId: string;
  /** False for people with view access, and for archived documents. */
  canComment: boolean;
}) {
  const queryClient = useQueryClient();
  const commentsQuery = useDocComments(pageId);
  const peopleQuery = useDocPeople(docId, canComment);
  const [showResolved, setShowResolved] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: docKeys.comments(pageId) });

  const resolve = useMutation({
    mutationFn: ({ id, resolved }: { id: string; resolved: boolean }) =>
      apiClient.resolveDocComment(id, resolved),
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
  const comments = commentsQuery.data ?? [];
  const threads = comments.filter((comment) => !comment.parent_comment_id);
  const resolvedCount = threads.filter((thread) => thread.resolved_at).length;
  const shown = threads.filter((thread) => showResolved || !thread.resolved_at);

  async function send(
    body: string,
    parentId: string | null,
    mentions: string[],
  ): Promise<boolean> {
    try {
      await apiClient.createDocComment(pageId, {
        body,
        parent_comment_id: parentId,
        mention_user_ids: mentions,
      });
    } catch (error) {
      notifyApiError(error, t("docs.couldNotComment"));
      return false;
    }
    void refresh();
    return true;
  }

  return (
    <div className="space-y-4">
      {canComment ? (
        <CommentForm
          label={t("docs.newComment")}
          submitLabel={t("docs.comment")}
          people={people}
          onSubmit={(body, mentions) => send(body, null, mentions)}
        />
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
      <ul className="m-0 list-none space-y-4 p-0">
        {shown.map((thread) => (
          <li
            key={thread.id}
            className="space-y-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] p-3"
          >
            {thread.resolved_at ? (
              <Badge color="teal" variant="light">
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
                <CommentForm
                  label={t("docs.replyTo", {
                    name: thread.author?.display_name ?? t("docs.deletedUser"),
                  })}
                  submitLabel={t("docs.reply")}
                  people={people}
                  onSubmit={(body, mentions) => send(body, thread.id, mentions)}
                />
                <Button
                  size="compact-sm"
                  variant="default"
                  disabled={resolve.isPending}
                  onClick={() =>
                    resolve.mutate({ id: thread.id, resolved: !thread.resolved_at })
                  }
                >
                  {thread.resolved_at ? t("docs.reopen") : t("docs.resolve")}
                </Button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CommentBody({ comment }: { comment: DocComment }) {
  return (
    <div>
      <p className="m-0 text-xs text-[var(--app-text-muted)]">
        <span className="font-semibold text-[var(--app-text)]">
          {comment.author?.display_name ?? t("docs.deletedUser")}
        </span>
        {" · "}
        {formatDateTime(comment.created_at)}
      </p>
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
  onSubmit,
}: {
  label: string;
  submitLabel: string;
  people: Mentionable[];
  /** Returns false if it was not sent, so the text is kept. */
  onSubmit: (body: string, mentionIds: string[]) => Promise<boolean>;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState("");
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<Mentionable[]>([]);
  const [sending, setSending] = useState(false);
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
    const sent = await onSubmit(trimmed, mentionedIds(trimmed, picked));
    setSending(false);
    if (!sent) return;
    setBody("");
    setPicked([]);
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
      {body.trim() ? (
        <Button type="submit" size="xs" mt={6} loading={sending}>
          {submitLabel}
        </Button>
      ) : null}
    </form>
  );
}
