import { ActionIcon, Button } from "@mantine/core";
import type { ReactNode } from "react";

import { useAuth } from "@/features/auth/components/auth-provider";
import { DotsIcon, PeopleIcon } from "@/features/board/components/board-ui-icons";
import { t } from "@/i18n";

import type { DocDetail } from "../types";
import type { LiveState } from "../utils/live-session";
import { DocMenu } from "./doc-actions";
import { CommentIcon } from "./doc-icons";
import { PersonAvatar } from "./person-avatar";

/** Above the open document: what it is, who is here, and everything that can be done with it. */
export function DocBar({
  doc,
  onShare,
  badges,
  children,
  end,
  menuItems,
}: {
  doc: DocDetail;
  onShare: () => void;
  badges?: ReactNode;
  /** Shown before the Share button. */
  children?: ReactNode;
  /** Shown after it. */
  end?: ReactNode;
  /** More for the start of the menu. */
  menuItems?: ReactNode;
}) {
  const description = [
    doc.board_name ?? t("shell.sharedWithYou"),
    doc.template_kind ? t("docs.template") : null,
    doc.is_wiki ? t("docs.wiki") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="doc-bar">
      <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h2 className="m-0 truncate text-sm font-semibold text-[var(--app-text)]">{doc.title}</h2>
          <p className="m-0 truncate text-xs text-[var(--app-text-muted)]">{description}</p>
        </div>
        {badges}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {children}
        <Button
          className="doc-bar-button"
          leftSection={<PeopleIcon />}
          // A board has its own Share button.
          aria-label={t("docs.shareDoc")}
          onClick={onShare}
        >
          {t("board.share")}
        </Button>
        {end}
        <DocMenu
          doc={doc}
          pageIds={doc.pages.map((item) => item.id)}
          extraItems={menuItems}
          target={
            <ActionIcon variant="default" size="lg" aria-label={t("docs.moreActions")}>
              <DotsIcon />
            </ActionIcon>
          }
        />
      </div>
    </div>
  );
}

/** Opens and closes the comments. */
export function CommentsSwitch({
  count,
  checked,
  onChange,
}: {
  /** How many are open. */
  count: number;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const label = count ? t("docs.commentsCount", { count }) : t("docs.comments");
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      className="doc-switch"
      onClick={() => onChange(!checked)}
    >
      <CommentIcon size={18} />
      {count ? <span className="text-xs font-semibold">{count}</span> : null}
      <span className="doc-switch-track" aria-hidden />
    </button>
  );
}

const MAX_PEOPLE = 5;

/** Everyone who has the page open, if someone else does. */
export function PeopleHere({ state }: { state: LiveState }) {
  const { user } = useAuth();
  // Someone with two tabs is one person.
  const people = new Map(state.people.map((person) => [person.user_id, person.name]));
  if (user) people.delete(user.id);
  if (!people.size) return null;
  if (user) people.set(user.id, user.display_name);
  const label = t("docs.peopleHere", { names: [...people.values()].join(", ") });

  return (
    <div role="img" aria-label={label} title={label} className="flex items-center gap-2">
      <span className="hidden text-sm text-[var(--app-text-muted)] sm:inline">
        {t("docs.hereNow", { count: people.size })}
      </span>
      <span className="flex items-center gap-1.5">
        {[...people].slice(0, MAX_PEOPLE).map(([id, name]) => (
          <span key={id} className="flex items-center gap-1.5">
            <PersonAvatar id={id} name={name} online />
            {people.size <= 2 ? (
              <span className="hidden max-w-[8rem] truncate text-sm font-medium text-[var(--app-text)] 2xl:inline">
                {name}
              </span>
            ) : null}
          </span>
        ))}
        {people.size > MAX_PEOPLE ? (
          <span className="text-xs text-[var(--app-text-muted)]">
            +{people.size - MAX_PEOPLE}
          </span>
        ) : null}
      </span>
    </div>
  );
}
