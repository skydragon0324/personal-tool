import { Button, Group, Popover, Stack, TextInput } from "@mantine/core";
import type { Extensions } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import { lazy, Suspense, useState } from "react";

import { t } from "@/i18n";
import { apiUrl } from "@/lib/api-client";

import { goTo, outline } from "../editor/collapse";
import { ATOMS } from "../editor/doc-schema";
import { isAllowedLink, isId, linkFromInput } from "../utils/doc-content";
import { useDocContext } from "./doc-context";
import { PageReferenceView, TaskReferenceView } from "./references";

/** A link to open or download a file that is attached to the page. */
function FileAttachmentView({ node, selected }: NodeViewProps) {
  const id: unknown = node.attrs.attachmentId;
  const name = String(node.attrs.name ?? "") || t("docEditor.file");
  return (
    <NodeViewWrapper>
      <div
        className={`my-2 flex items-center gap-3 rounded-lg border bg-[var(--app-surface)] px-3 py-2 ${
          selected ? "border-[var(--app-primary)]" : "border-[var(--app-border)]"
        }`}
      >
        <span aria-hidden className="text-lg">
          📎
        </span>
        {isId(id) ? (
          <a
            href={apiUrl(`/api/v1/doc-attachments/${id}/download`)}
            target="_blank"
            rel="noopener noreferrer"
            draggable={false}
            className="min-w-0 break-words font-medium text-[var(--app-primary)] hover:underline"
          >
            {name}
          </a>
        ) : (
          name
        )}
      </div>
    </NodeViewWrapper>
  );
}

const BUTTON_CLASS =
  "inline-flex min-h-9 max-w-full items-center rounded-full bg-[var(--app-primary)] px-4 py-1.5 font-medium text-[var(--app-surface)] no-underline hover:bg-[var(--app-primary-hover)]";

/** A link that looks like a button. Clicking it while editing changes it instead. */
function DocButtonView({ node, selected, editor, updateAttributes }: NodeViewProps) {
  const label = String(node.attrs.label ?? "");
  const href = isAllowedLink(node.attrs.href) ? node.attrs.href : "";
  const [opened, setOpened] = useState(false);
  const [newLabel, setNewLabel] = useState(label);
  const [newLink, setNewLink] = useState(href);
  const link = linkFromInput(newLink);
  const text = label || t("docEditor.button");

  if (!editor.isEditable) {
    return (
      <NodeViewWrapper className="my-2">
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className={BUTTON_CLASS}>
            {text}
          </a>
        ) : (
          <span className={BUTTON_CLASS}>{text}</span>
        )}
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper className="my-2">
      <Popover opened={opened} onChange={setOpened} trapFocus withArrow shadow="md" width={300}>
        <Popover.Target>
          <button
            type="button"
            className={`${BUTTON_CLASS} ${selected ? "outline outline-2 outline-offset-2 outline-[var(--app-primary)]" : ""}`}
            onClick={() => {
              setNewLabel(label);
              setNewLink(href);
              setOpened((current) => !current);
            }}
          >
            {text}
          </button>
        </Popover.Target>
        <Popover.Dropdown>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (newLink.trim() && !link) return;
              updateAttributes({ label: newLabel.trim(), href: link ?? "" });
              setOpened(false);
            }}
          >
            <Stack gap="xs">
              <TextInput
                label={t("docEditor.buttonLabel")}
                value={newLabel}
                onChange={(event) => setNewLabel(event.currentTarget.value)}
                maxLength={100}
                data-autofocus
              />
              <TextInput
                label={t("docEditor.linkAddress")}
                placeholder="https://"
                value={newLink}
                onChange={(event) => setNewLink(event.currentTarget.value)}
                maxLength={2000}
                error={newLink.trim() && !link ? t("docEditor.linkInvalid") : undefined}
              />
              <Group justify="flex-end" gap="xs">
                {href ? (
                  <Button
                    component="a"
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    size="xs"
                    variant="default"
                  >
                    {t("docEditor.openLink")}
                  </Button>
                ) : null}
                <Button type="submit" size="xs">
                  {t("common.save")}
                </Button>
              </Group>
            </Stack>
          </form>
        </Popover.Dropdown>
      </Popover>
    </NodeViewWrapper>
  );
}

/** The page's headings, always up to date. */
function TableOfContentsView({ editor, selected }: NodeViewProps) {
  const items = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current.isDestroyed
        ? []
        : outline(current.state.doc).map(({ text, level }) => ({ text, level })),
  });
  const top = Math.min(...items.map((item) => item.level));

  return (
    <NodeViewWrapper
      as="nav"
      aria-label={t("docEditor.tableOfContents")}
      className={`my-3 rounded-lg border px-4 py-3 ${
        selected ? "border-[var(--app-primary)]" : "border-[var(--app-border)]"
      }`}
    >
      <p className="m-0 text-xs font-semibold uppercase tracking-wide text-[var(--app-text-muted)]">
        {t("docEditor.tableOfContents")}
      </p>
      {items.length ? (
        <ul className="doc-toc m-0 mt-1 p-0">
          {items.map((item, index) => (
            <li key={index} style={{ paddingLeft: `${(item.level - top) * 1.1}rem` }}>
              <button
                type="button"
                className="max-w-full break-words py-1 text-left text-[var(--app-primary)] hover:underline"
                onClick={() => {
                  // Its position now. It may have moved since this was shown.
                  const heading = outline(editor.state.doc)[index];
                  if (heading) goTo(editor, heading.pos + 1);
                }}
              >
                {item.text}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 mt-1 text-sm text-[var(--app-text-muted)]">{t("docEditor.noHeadings")}</p>
      )}
    </NodeViewWrapper>
  );
}

// Loaded later, because it contains another editor, which needs this file.
const SyncedBlock = lazy(() =>
  import("./synced-block").then((module) => ({ default: module.SyncedBlock })),
);

function SyncedBlockView({ node, selected }: NodeViewProps) {
  const { insideSyncedBlock } = useDocContext();
  const id: unknown = node.attrs.syncedId;
  return (
    <NodeViewWrapper className={`doc-synced ${selected ? "is-selected" : ""}`}>
      {isId(id) && !insideSyncedBlock ? (
        <Suspense fallback={<p className="m-0 p-3 text-sm">{t("common.loading")}</p>}>
          <SyncedBlock key={id} syncedId={id} />
        </Suspense>
      ) : (
        <p className="m-0 p-3 text-sm">{t("docEditor.syncedUnavailable")}</p>
      )}
    </NodeViewWrapper>
  );
}

/** Whether an event in a synced block is for the editor inside it, and not for the one around it. */
function isForInnerEditor(event: Event): boolean {
  if (/^(drag|drop)/.test(event.type)) return false;
  // With the whole block selected, the browser also sends these from inside it. What has the focus
  // says which editor is meant.
  const from = /^(copy|cut|paste)$/.test(event.type) ? document.activeElement : event.target;
  const element = from instanceof Element ? from : from instanceof Node ? from.parentElement : null;
  return Boolean(element?.closest(".doc-synced"));
}

/** `ATOMS`, with the components that show them. */
export const ATOM_VIEWS: Extensions = [
  ATOMS.taskReference.extend({
    addNodeView: () => ReactNodeViewRenderer(TaskReferenceView, { as: "span" }),
  }),
  ATOMS.pageReference.extend({
    addNodeView: () => ReactNodeViewRenderer(PageReferenceView, { as: "span" }),
  }),
  ATOMS.fileAttachment.extend({
    addNodeView: () => ReactNodeViewRenderer(FileAttachmentView),
  }),
  ATOMS.docButton.extend({ addNodeView: () => ReactNodeViewRenderer(DocButtonView) }),
  ATOMS.tableOfContents.extend({
    addNodeView: () => ReactNodeViewRenderer(TableOfContentsView),
  }),
  ATOMS.syncedBlock.extend({
    addNodeView: () =>
      ReactNodeViewRenderer(SyncedBlockView, {
        stopEvent: ({ event }) => isForInnerEditor(event),
        ignoreMutation: () => true,
      }),
  }),
];
