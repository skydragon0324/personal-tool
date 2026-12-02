import { Button, Group, Popover, TextInput } from "@mantine/core";
import type { Editor } from "@tiptap/core";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { colorName, t } from "@/i18n";

import { ACCENTS, BACKGROUNDS, COLOR_NAMES } from "../editor/colors";
import { textStyles, type MenuEntry } from "../editor/menus";
import { linkFromInput } from "../utils/doc-content";
import { ActionMenu } from "./action-menu";

export interface SelectionActions {
  /** Null for people who cannot comment, and in synced blocks. */
  comment: (() => void) | null;
  createTask: () => void;
  /** Null where a page cannot be added. */
  createSubpage: (() => void) | null;
}

const SIZES = ["12", "14", "16", "18", "24", "32"];
const FONTS = [
  { value: "Georgia, serif", label: "Georgia" },
  { value: "Courier New, monospace", label: "Courier" },
  { value: "Trebuchet MS, sans-serif", label: "Trebuchet" },
];

function lookMenu(editor: Editor): MenuEntry[] {
  const chain = () => editor.chain().focus();
  const style = editor.getAttributes("textStyle");
  const choices = (
    current: unknown,
    values: Record<string, string>,
    choose: (value: string) => unknown,
    clear: () => unknown,
  ) => [
    { id: "none", label: t("docEditor.noColor"), checked: !current, run: clear },
    ...COLOR_NAMES.map((name) => ({
      id: name,
      label: colorName(name),
      swatch: values[name],
      checked: current === values[name],
      run: () => choose(values[name]),
    })),
  ];
  return [
    {
      id: "textColor",
      label: t("docEditor.textColor"),
      items: choices(
        style.color,
        ACCENTS,
        (color) => chain().setColor(color).run(),
        () => chain().unsetColor().run(),
      ),
    },
    {
      id: "highlight",
      label: t("docEditor.highlight"),
      items: choices(
        editor.getAttributes("highlight").color,
        BACKGROUNDS,
        (color) => chain().setHighlight({ color }).run(),
        () => chain().unsetHighlight().run(),
      ),
    },
    {
      id: "badge",
      label: t("docEditor.badge"),
      items: choices(
        editor.getAttributes("badge").color,
        ACCENTS,
        (color) => chain().setMark("badge", { color }).run(),
        () => chain().unsetMark("badge").run(),
      ),
    },
    {
      id: "size",
      label: t("editor.size"),
      items: [
        {
          id: "default",
          label: t("editor.defaultFont"),
          checked: !style.fontSize,
          run: () =>
            chain().setMark("textStyle", { fontSize: null }).removeEmptyTextStyle().run(),
        },
        ...SIZES.map((size) => ({
          id: size,
          label: size,
          checked: style.fontSize === size,
          run: () => chain().setMark("textStyle", { fontSize: size }).run(),
        })),
      ],
    },
    {
      id: "font",
      label: t("editor.font"),
      items: [
        {
          id: "default",
          label: t("editor.defaultFont"),
          checked: !style.fontFamily,
          run: () => chain().unsetFontFamily().run(),
        },
        ...FONTS.map(({ value, label }) => ({
          id: label,
          label,
          checked: style.fontFamily === value,
          run: () => chain().setFontFamily(value).run(),
        })),
      ],
    },
    "divider",
    {
      id: "clear",
      label: t("editor.clearFormatting"),
      run: () => chain().unsetAllMarks().run(),
    },
  ];
}

function alignMenu(editor: Editor): MenuEntry[] {
  return (["left", "center", "right", "justify"] as const).map((align) => ({
    id: align,
    label: {
      left: t("docEditor.alignLeft"),
      center: t("docEditor.alignCenter"),
      right: t("docEditor.alignRight"),
      justify: t("docEditor.alignJustify"),
    }[align],
    checked: editor.isActive({ textAlign: align }),
    run: () =>
      align === "left"
        ? editor.chain().focus().unsetTextAlign().run()
        : editor.chain().focus().setTextAlign(align).run(),
  }));
}

/** The actions for selected text. Commenters only get the one they can use. */
export function SelectionToolbar({
  editor,
  shellRef,
  visible,
  actions,
  focusRef,
}: {
  editor: Editor;
  shellRef: RefObject<HTMLDivElement | null>;
  /** The editor, or one of its menus, has the focus. */
  visible: boolean;
  actions: SelectionActions;
  /** Set to a function that moves the focus to the toolbar. */
  focusRef: { current: () => boolean };
}) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<"style" | "look" | "align" | "link" | null>(null);
  const [pressed, setPressed] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (current.isDestroyed) return null;
      const { selection, doc } = current.state;
      if (
        !(selection instanceof TextSelection || selection instanceof AllSelection) ||
        selection.empty ||
        !doc.textBetween(selection.from, selection.to, "", "x").length
      ) {
        return null;
      }
      return {
        from: selection.from,
        to: selection.to,
        bold: current.isActive("bold"),
        italic: current.isActive("italic"),
        underline: current.isActive("underline"),
        strike: current.isActive("strike"),
        code: current.isActive("code"),
        link: current.isActive("link"),
        inCode: current.isActive("codeBlock"),
      };
    },
  });

  // While text is being selected with the mouse, the toolbar would be in the way.
  useEffect(() => {
    const { dom } = editor.view;
    const down = () => setPressed(true);
    const up = () => setPressed(false);
    dom.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      dom.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [editor]);

  const editable = editor.isEditable;
  const shown = state !== null && (visible || menu !== null) && !pressed;
  const usable = shown && (editable || actions.comment !== null);
  useEffect(() => {
    if (!usable) setMenu(null);
  }, [usable]);

  focusRef.current = () => {
    const first = toolbarRef.current?.querySelector<HTMLElement>("button");
    first?.focus();
    return Boolean(first);
  };

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    const shell = shellRef.current;
    if (!toolbar || !shell || !state || editor.isDestroyed) return;
    const size = editor.state.doc.content.size;
    const start = editor.view.coordsAtPos(Math.min(state.from, size));
    const end = editor.view.coordsAtPos(Math.min(state.to, size), -1);
    const origin = shell.getBoundingClientRect();
    const { offsetHeight: height, offsetWidth: width } = toolbar;
    // Phones show their own menu above the selection.
    const isTouch = window.matchMedia("(pointer: coarse)").matches;
    const below = isTouch || start.top < height + 130;
    const left = Math.max(8, Math.min(start.left - 20, window.innerWidth - width - 8));
    toolbar.style.left = `${left - origin.left}px`;
    toolbar.style.top = `${(below ? end.bottom + (isTouch ? 28 : 8) : start.top - height - 8) - origin.top}px`;
  });

  if (!usable || !state) return null;

  const chain = () => editor.chain().focus();
  const button = (
    label: string,
    content: ReactNode,
    onClick: () => unknown,
    isOn?: boolean,
  ) => (
    <button
      type="button"
      className="doc-toolbar-button"
      aria-label={label}
      title={label}
      aria-pressed={isOn}
      onClick={() => onClick()}
    >
      {content}
    </button>
  );
  const menuButton = (
    name: "style" | "look" | "align",
    label: string,
    content: ReactNode,
    entries: () => MenuEntry[],
  ) => (
    <ActionMenu
      opened={menu === name}
      onChange={(opened) => setMenu(opened ? name : null)}
      label={label}
      entries={entries}
      onClosed={() => editor.view.focus()}
    >
      <button type="button" className="doc-toolbar-button" aria-label={label} title={label}>
        {content} <span aria-hidden>▾</span>
      </button>
    </ActionMenu>
  );

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { target } = event;
    if (!(target instanceof HTMLElement) || !toolbarRef.current?.contains(target)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      editor.view.focus();
      return;
    }
    const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!move) return;
    const buttons = Array.from(toolbarRef.current.querySelectorAll<HTMLElement>("button"));
    const index = buttons.indexOf(target);
    if (index < 0) return;
    event.preventDefault();
    buttons[(index + move + buttons.length) % buttons.length].focus();
  }

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      tabIndex={-1}
      aria-label={t("docEditor.selectionActions")}
      className="doc-floating doc-toolbar"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        // Keep the text selected. The link's field is not inside this element.
        if (event.target instanceof Node && toolbarRef.current?.contains(event.target)) {
          event.preventDefault();
        }
      }}
    >
      {editable && !state.inCode ? (
        <>
          {menuButton("style", t("docEditor.turnInto"), "T", () => textStyles(editor))}
          {button(
            t("editor.bold"),
            <b>B</b>,
            () => chain().toggleBold().run(),
            state.bold,
          )}
          {button(
            t("editor.italic"),
            <i>I</i>,
            () => chain().toggleItalic().run(),
            state.italic,
          )}
          {button(
            t("editor.underline"),
            <u>U</u>,
            () => chain().toggleUnderline().run(),
            state.underline,
          )}
          {button(
            t("editor.strike"),
            <s>S</s>,
            () => chain().toggleStrike().run(),
            state.strike,
          )}
          {button(
            t("editor.code"),
            <span className="font-mono text-xs">{"</>"}</span>,
            () => chain().toggleCode().run(),
            state.code,
          )}
          {menuButton("look", t("docEditor.look"), "A", () => lookMenu(editor))}
          {menuButton("align", t("docEditor.align"), "≡", () => alignMenu(editor))}
          <LinkButton
            editor={editor}
            isLink={state.link}
            opened={menu === "link"}
            onChange={(opened) => setMenu(opened ? "link" : null)}
          />
          <span className="doc-toolbar-divider" aria-hidden />
        </>
      ) : null}
      {actions.comment
        ? button(t("docs.comment"), t("docs.comment"), actions.comment)
        : null}
      {editable ? button(t("docs.taskFromText"), t("docEditor.task"), actions.createTask) : null}
      {editable && actions.createSubpage
        ? button(t("docEditor.subpageFromText"), t("docEditor.subpage"), actions.createSubpage)
        : null}
    </div>
  );
}

function LinkButton({
  editor,
  isLink,
  opened,
  onChange,
}: {
  editor: Editor;
  isLink: boolean;
  opened: boolean;
  onChange: (opened: boolean) => void;
}) {
  const [value, setValue] = useState("");
  const link = linkFromInput(value);
  useEffect(() => {
    if (opened) setValue(String(editor.getAttributes("link").href ?? ""));
  }, [editor, opened]);
  const chain = () => editor.chain().focus().extendMarkRange("link");

  return (
    <Popover
      opened={opened}
      onChange={onChange}
      trapFocus
      withArrow
      shadow="md"
      width={290}
      withinPortal
    >
      <Popover.Target>
        <button
          type="button"
          className="doc-toolbar-button"
          aria-label={t("editor.link")}
          title={t("editor.link")}
          aria-pressed={isLink}
          onClick={() => onChange(!opened)}
        >
          🔗
        </button>
      </Popover.Target>
      <Popover.Dropdown>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!link) return;
            onChange(false);
            chain().setLink({ href: link }).run();
          }}
        >
          <TextInput
            label={t("docEditor.linkAddress")}
            placeholder="https://"
            value={value}
            onChange={(event) => setValue(event.currentTarget.value)}
            maxLength={2000}
            error={value.trim() && !link ? t("docEditor.linkInvalid") : undefined}
            data-autofocus
          />
          <Group gap="xs" justify="flex-end" mt="xs">
            {isLink ? (
              <>
                <Button
                  size="xs"
                  variant="default"
                  onClick={() => {
                    onChange(false);
                    chain().unsetLink().run();
                  }}
                >
                  {t("editor.unlink")}
                </Button>
                {link ? (
                  <Button
                    component="a"
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    size="xs"
                    variant="default"
                  >
                    {t("docEditor.openLink")}
                  </Button>
                ) : null}
              </>
            ) : null}
            <Button type="submit" size="xs" disabled={!link}>
              {t("common.save")}
            </Button>
          </Group>
        </form>
      </Popover.Dropdown>
    </Popover>
  );
}
