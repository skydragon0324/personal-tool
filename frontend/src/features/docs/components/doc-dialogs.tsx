import { Button, Group, Modal, Radio, Select, Stack, Text, TextInput } from "@mantine/core";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { activeBoards, useBoards } from "@/features/board/hooks/use-boards";
import { readLastBoardId } from "@/features/board/utils/last-board";
import { t } from "@/i18n";

import type { DocPageSummary } from "../types";
import { childPages, flattenPages, subtreeIds } from "../utils/page-tree";

const TITLE_MAX = 160;

/** The active boards the user can add things to, with `preferred` or the last opened one chosen. */
export function useBoardChoice(opened: boolean, preferred: string | null = null) {
  const boardsQuery = useBoards(false);
  const boards = useMemo(() => activeBoards(boardsQuery.data), [boardsQuery.data]);
  const [chosen, setBoardId] = useState<string | null>(null);

  useEffect(() => {
    if (opened) setBoardId(null);
  }, [opened]);

  const has = (id: string | null) => id !== null && boards.some((board) => board.id === id);
  const last = readLastBoardId(window.localStorage);
  const boardId =
    [chosen, preferred, last].find((id) => has(id ?? null)) ?? boards[0]?.id ?? null;
  return {
    boardId,
    setBoardId,
    options: boards.map((board) => ({
      value: board.id,
      label: board.role === "member" ? t("boards.sharedSuffix", { name: board.name }) : board.name,
    })),
    isEmpty: boardsQuery.isSuccess && boards.length === 0,
  };
}

function DialogButtons({
  submitLabel,
  submitting,
  disabled,
  color,
  onClose,
  onSubmit,
}: {
  submitLabel: string;
  submitting?: boolean;
  disabled?: boolean;
  color?: string;
  onClose: () => void;
  /** Leave out to submit the form around the buttons. */
  onSubmit?: () => void;
}) {
  return (
    <Group justify="flex-end" mt="xs">
      <Button variant="default" onClick={onClose}>
        {t("common.cancel")}
      </Button>
      <Button
        type={onSubmit ? "button" : "submit"}
        onClick={onSubmit}
        loading={submitting}
        disabled={disabled}
        color={color}
      >
        {submitLabel}
      </Button>
    </Group>
  );
}

/** Asks for a title. `children` adds more fields below it. */
export function TitleModal({
  opened,
  heading,
  label,
  initial = "",
  submitLabel,
  submitting,
  disabled,
  children,
  onClose,
  onSubmit,
}: {
  opened: boolean;
  heading: string;
  label: string;
  initial?: string;
  submitLabel: string;
  submitting?: boolean;
  disabled?: boolean;
  children?: ReactNode;
  onClose: () => void;
  onSubmit: (title: string) => void;
}) {
  const [title, setTitle] = useState(initial);
  useEffect(() => {
    if (opened) setTitle(initial);
  }, [initial, opened]);
  const trimmed = title.trim();

  return (
    <Modal opened={opened} onClose={onClose} title={heading} radius="lg">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmed && !disabled && !submitting) onSubmit(trimmed);
        }}
      >
        <Stack gap="sm">
          <TextInput
            label={label}
            value={title}
            onChange={(event) => setTitle(event.currentTarget.value)}
            maxLength={TITLE_MAX}
            required
            data-autofocus
          />
          {children}
          <DialogButtons
            submitLabel={submitLabel}
            submitting={submitting}
            disabled={!trimmed || disabled}
            onClose={onClose}
          />
        </Stack>
      </form>
    </Modal>
  );
}

export function NewDocModal({
  opened,
  submitting,
  onClose,
  onSubmit,
}: {
  opened: boolean;
  submitting?: boolean;
  onClose: () => void;
  onSubmit: (title: string, boardId: string) => void;
}) {
  const { boardId, setBoardId, options, isEmpty } = useBoardChoice(opened);
  return (
    <TitleModal
      opened={opened}
      heading={t("docs.newDoc")}
      label={t("docs.docTitle")}
      submitLabel={t("docs.createDoc")}
      submitting={submitting}
      disabled={!boardId}
      onClose={onClose}
      onSubmit={(title) => boardId && onSubmit(title, boardId)}
    >
      <Select
        label={t("board.board")}
        description={isEmpty ? t("docs.noBoards") : t("docs.boardHint")}
        data={options}
        value={boardId}
        onChange={setBoardId}
        allowDeselect={false}
        searchable
      />
    </TitleModal>
  );
}

export function DuplicateDocModal({
  doc,
  submitting,
  onClose,
  onSubmit,
}: {
  doc: { title: string; board_id: string | null } | null;
  submitting?: boolean;
  onClose: () => void;
  onSubmit: (boardId: string) => void;
}) {
  const { boardId, setBoardId, options, isEmpty } = useBoardChoice(
    doc !== null,
    doc?.board_id ?? null,
  );
  return (
    <Modal
      opened={doc !== null}
      onClose={onClose}
      title={t("docs.duplicateTitle", { title: doc?.title ?? "" })}
      radius="lg"
    >
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t("docs.duplicateBody")}
        </Text>
        <Select
          label={t("docs.duplicateTo")}
          description={isEmpty ? t("docs.noBoards") : undefined}
          data={options}
          value={boardId}
          onChange={setBoardId}
          allowDeselect={false}
          searchable
        />
        <DialogButtons
          submitLabel={t("task.duplicate")}
          submitting={submitting}
          disabled={!boardId}
          onClose={onClose}
          onSubmit={() => boardId && onSubmit(boardId)}
        />
      </Stack>
    </Modal>
  );
}

const TOP_LEVEL = "top";
const FIRST = "first";

/** Moves a page anywhere in its document, except inside itself. */
export function MovePageModal({
  page,
  pages,
  submitting,
  onClose,
  onSubmit,
}: {
  page: DocPageSummary | null;
  pages: DocPageSummary[];
  submitting?: boolean;
  onClose: () => void;
  onSubmit: (parentId: string | null, position: number) => void;
}) {
  const [parent, setParent] = useState(TOP_LEVEL);
  const [after, setAfter] = useState(FIRST);

  /** The pages already in that place, without the one being moved. */
  const siblingsIn = (parentId: string) =>
    childPages(pages, parentId === TOP_LEVEL ? null : parentId).filter(
      (item) => item.id !== page?.id,
    );

  // Start from where the page is now. Later changes to the tree must not reset the choices.
  const pageId = page?.id;
  useEffect(() => {
    if (!page) return;
    const parentId = page.parent_page_id ?? TOP_LEVEL;
    setParent(parentId);
    setAfter(siblingsIn(parentId)[page.position - 1]?.id ?? FIRST);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);

  const inside = page ? subtreeIds(pages, page.id) : new Set<string>();
  const parents = flattenPages(pages).filter((node) => !inside.has(node.page.id));
  const siblings = siblingsIn(parent);
  const placeExists = siblings.some((item) => item.id === after);

  return (
    <Modal
      opened={page !== null}
      onClose={onClose}
      title={t("docs.moveTitle", { title: page?.title ?? "" })}
      radius="lg"
    >
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t("docs.moveBody")}
        </Text>
        <Select
          label={t("docs.moveInside")}
          data={[
            { value: TOP_LEVEL, label: t("docs.topLevel") },
            ...parents.map((node) => ({
              value: node.page.id,
              // Non-breaking spaces show the level.
              label: `${"   ".repeat(node.depth)}${node.page.title}`,
            })),
          ]}
          value={parent}
          onChange={(value) => {
            const next = value ?? TOP_LEVEL;
            setParent(next);
            setAfter(siblingsIn(next).at(-1)?.id ?? FIRST);
          }}
          allowDeselect={false}
        />
        <Select
          label={t("docs.movePlace")}
          data={[
            { value: FIRST, label: t("docs.placeFirst") },
            ...siblings.map((item) => ({
              value: item.id,
              label: t("docs.placeAfter", { title: item.title }),
            })),
          ]}
          value={placeExists ? after : FIRST}
          onChange={(value) => setAfter(value ?? FIRST)}
          allowDeselect={false}
        />
        <DialogButtons
          submitLabel={t("docs.move")}
          submitting={submitting}
          onClose={onClose}
          onSubmit={() =>
            onSubmit(
              parent === TOP_LEVEL ? null : parent,
              siblings.findIndex((item) => item.id === after) + 1,
            )
          }
        />
      </Stack>
    </Modal>
  );
}

/** Says what happens to subpages, and lets the user choose. */
export function DeletePageModal({
  page,
  pages,
  submitting,
  onClose,
  onSubmit,
}: {
  page: DocPageSummary | null;
  pages: DocPageSummary[];
  submitting?: boolean;
  onClose: () => void;
  onSubmit: (children: "move" | "delete") => void;
}) {
  const [children, setChildren] = useState<"move" | "delete">("move");
  useEffect(() => setChildren("move"), [page?.id]);
  const below = page ? subtreeIds(pages, page.id).size - 1 : 0;
  const isEverything = below + 1 >= pages.length;

  return (
    <Modal
      opened={page !== null}
      onClose={onClose}
      title={t("docs.deleteTitle", { title: page?.title ?? "" })}
      radius="lg"
    >
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t("docs.deleteBody")}
        </Text>
        {below > 0 ? (
          <Radio.Group
            label={t("docs.deleteSubpages", { count: below })}
            value={children}
            onChange={(value) => setChildren(value as "move" | "delete")}
          >
            <Stack gap="xs" mt="xs">
              <Radio value="move" label={t("docs.deleteMove")} />
              <Radio
                value="delete"
                label={t("docs.deleteAll")}
                description={isEverything ? t("docs.deleteAllBlocked") : undefined}
                disabled={isEverything}
              />
            </Stack>
          </Radio.Group>
        ) : null}
        <DialogButtons
          submitLabel={t("common.delete")}
          color="red"
          submitting={submitting}
          onClose={onClose}
          onSubmit={() => onSubmit(children)}
        />
      </Stack>
    </Modal>
  );
}
