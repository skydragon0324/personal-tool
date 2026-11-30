import { RichTextEditor } from "@mantine/tiptap";
import { Button, Group, Select, Tooltip } from "@mantine/core";
import { useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import { TextStyle } from "@tiptap/extension-text-style";
import FontFamily from "@tiptap/extension-font-family";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Image from "@tiptap/extension-image";
import { Color } from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { Extension, type Extensions } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import type { Editor } from "@tiptap/react";

import type { TiptapJSON } from "@/features/board/types";
import { t } from "@/i18n";
import { editorLabels } from "@/i18n/editor-labels";

const FONT_SIZES = ["12", "14", "16", "18", "24", "32"];
const FONTS = () => [
  { value: "inherit", label: t("editor.defaultFont") },
  { value: "Georgia, serif", label: "Georgia" },
  { value: "Courier New, monospace", label: "Courier" },
  { value: "Trebuchet MS, sans-serif", label: "Trebuchet" },
];

const TEXT_COLORS = [
  "#25262b",
  "#868e96",
  "#fa5252",
  "#e64980",
  "#be4bdb",
  "#7950f2",
  "#4c6ef5",
  "#228be6",
  "#15aabf",
  "#12b886",
  "#40c057",
  "#82c91e",
  "#fab005",
  "#fd7e14",
];

const FontSize = Extension.create({
  name: "fontSize",
  addGlobalAttributes() {
    return [
      {
        types: ["textStyle"],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element) =>
              element.style.fontSize?.replace("px", "") || null,
            renderHTML: (attributes) => {
              if (!attributes.fontSize) return {};
              return { style: `font-size: ${attributes.fontSize}px` };
            },
          },
        },
      },
    ];
  },
});

const TaskImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      alt: {
        default: null,
        parseHTML: (element) => element.getAttribute("alt"),
        renderHTML: (attributes) => (attributes.alt ? { alt: attributes.alt } : {}),
      },
      pendingId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-pending-id"),
        renderHTML: (attributes) =>
          attributes.pendingId ? { "data-pending-id": attributes.pendingId } : {},
      },
    };
  },
});

interface TaskRichTextEditorProps {
  /** Added to the standard ones. Always pass the same list: a new one restarts the editor. */
  extraExtensions?: Extensions;
  /** When false, the content can only be read and there is no toolbar. */
  editable?: boolean;
  value: TiptapJSON | null;
  onChange: (value: TiptapJSON) => void;
  placeholder?: string;
  onEditorReady?: (editor: Editor | null) => void;
  extraToolbar?: ReactNode;
  /** Images pasted or dropped into the text. When set, the editor inserts nothing itself. */
  onImageFiles?: (files: File[]) => void;
  /** Opens an image in the text for markup: from the toolbar when it is selected, or by double-click. */
  onAnnotateImage?: (image: EditorImage) => void;
}

/** An image node in the text, by position. */
export interface EditorImage {
  pos: number;
  src: string;
  alt: string;
  pendingId: string | null;
}

function editorImageAt(pos: number, attrs: Record<string, unknown>): EditorImage | null {
  const src = typeof attrs.src === "string" ? attrs.src : "";
  if (!src) return null;
  return {
    pos,
    src,
    alt: typeof attrs.alt === "string" ? attrs.alt : "",
    pendingId: typeof attrs.pendingId === "string" ? attrs.pendingId : null,
  };
}

/** The image files in a paste or drop, if any. */
export function imageFilesFrom(data: DataTransfer | null | undefined): File[] {
  return Array.from(data?.files ?? []).filter((file) => file.type.startsWith("image/"));
}

const NO_EXTENSIONS: Extensions = [];

export function TaskRichTextEditor({
  extraExtensions = NO_EXTENSIONS,
  editable = true,
  value,
  onChange,
  placeholder = t("editor.placeholder"),
  onEditorReady,
  extraToolbar,
  onImageFiles,
  onAnnotateImage,
}: TaskRichTextEditorProps) {
  // Read through a ref: the editor is created once, but the handler can change between renders.
  const imageFilesHandler = useRef(onImageFiles);
  imageFilesHandler.current = onImageFiles;
  const annotateHandler = useRef(onAnnotateImage);
  annotateHandler.current = onAnnotateImage;

  const extensions = useMemo(
    () => [
      StarterKit,
      Underline,
      Link.configure({ openOnClick: false }),
      TextStyle,
      FontSize,
      FontFamily,
      Color,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Placeholder.configure({ placeholder }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TaskImage.configure({ inline: false, allowBase64: false }),
      ...extraExtensions,
    ],
    [placeholder, extraExtensions],
  );

  const editor = useEditor({
    extensions,
    editable,
    content: value ?? { type: "doc", content: [{ type: "paragraph" }] },
    onUpdate: ({ editor: current }) => {
      if (current.isDestroyed) return;
      onChange(current.getJSON() as TiptapJSON);
    },
    immediatelyRender: false,
    editorProps: {
      handlePaste: (_view, event) => {
        const files = imageFilesFrom(event.clipboardData);
        if (!files.length || !imageFilesHandler.current) return false;
        event.preventDefault();
        imageFilesHandler.current(files);
        return true;
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved) return false; // Moving an image already in the text.
        const files = imageFilesFrom(event.dataTransfer);
        if (!files.length || !imageFilesHandler.current) return false;
        event.preventDefault();
        imageFilesHandler.current(files);
        return true;
      },
      handleDoubleClickOn: (_view, _pos, node, nodePos, _event, direct) => {
        if (!direct || node.type.name !== "image" || !annotateHandler.current) return false;
        const image = editorImageAt(nodePos, node.attrs);
        if (!image) return false;
        annotateHandler.current(image);
        return true;
      },
    },
  });

  useEffect(() => {
    // `false`: this is not a change to the text, so it must not call onChange.
    if (editor && !editor.isDestroyed) editor.setEditable(editable, false);
  }, [editor, editable]);

  useEffect(() => {
    onEditorReady?.(editor ?? null);
    return () => {
      onEditorReady?.(null);
    };
  }, [editor, onEditorReady]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || value == null) return;
    const current = JSON.stringify(editor.getJSON());
    const next = JSON.stringify(value);
    if (current !== next) {
      editor.commands.setContent(value, false);
    }
  }, [editor, value]);

  if (!editor || editor.isDestroyed) {
    return (
      <div className="min-h-[220px] rounded-md border border-[var(--app-border)] bg-[var(--app-surface-muted)]" />
    );
  }

  const currentSize = editor.getAttributes("textStyle").fontSize || "";
  const currentFont = editor.getAttributes("textStyle").fontFamily || "inherit";
  const selection = editor.state.selection;
  const selectedImage =
    selection instanceof NodeSelection && selection.node.type.name === "image"
      ? editorImageAt(selection.from, selection.node.attrs)
      : null;

  return (
    // task-content-editor: images in the text show as thumbnails (see globals.css).
    <RichTextEditor editor={editor} labels={editorLabels()} className="task-content-editor">
      {editable ? (
      <RichTextEditor.Toolbar sticky stickyOffset={0} className="flex flex-wrap gap-y-1">
        <RichTextEditor.ControlsGroup>
          <RichTextEditor.Undo />
          <RichTextEditor.Redo />
        </RichTextEditor.ControlsGroup>

        <RichTextEditor.ControlsGroup>
          <RichTextEditor.Bold />
          <RichTextEditor.Italic />
          <RichTextEditor.Underline />
          <RichTextEditor.Strikethrough />
          <RichTextEditor.ClearFormatting />
        </RichTextEditor.ControlsGroup>

        <RichTextEditor.ControlsGroup>
          <RichTextEditor.H1 />
          <RichTextEditor.H2 />
          <RichTextEditor.H3 />
        </RichTextEditor.ControlsGroup>

        <Group gap={6} wrap="wrap">
          <Select
            size="xs"
            w={90}
            placeholder={t("editor.size")}
            data={FONT_SIZES.map((s) => ({ value: s, label: `${s}px` }))}
            value={currentSize || null}
            onChange={(size) => {
              if (!editor || editor.isDestroyed) return;
              if (!size) {
                editor.chain().focus().setMark("textStyle", { fontSize: null }).run();
                return;
              }
              editor.chain().focus().setMark("textStyle", { fontSize: size }).run();
            }}
            allowDeselect
            comboboxProps={{ withinPortal: true, zIndex: 400 }}
          />
          <Select
            size="xs"
            w={130}
            placeholder={t("editor.font")}
            data={FONTS()}
            value={currentFont}
            onChange={(font) => {
              if (!editor || editor.isDestroyed) return;
              if (!font || font === "inherit") {
                editor.chain().focus().unsetFontFamily().run();
                return;
              }
              editor.chain().focus().setFontFamily(font).run();
            }}
            comboboxProps={{ withinPortal: true, zIndex: 400 }}
          />
        </Group>

        <RichTextEditor.ControlsGroup>
          <RichTextEditor.BulletList />
          <RichTextEditor.OrderedList />
          <RichTextEditor.TaskList />
        </RichTextEditor.ControlsGroup>

        <RichTextEditor.ControlsGroup>
          <RichTextEditor.Blockquote />
          <RichTextEditor.Code />
          <RichTextEditor.CodeBlock />
          <RichTextEditor.Hr />
        </RichTextEditor.ControlsGroup>

        <RichTextEditor.ControlsGroup>
          <RichTextEditor.AlignLeft />
          <RichTextEditor.AlignCenter />
          <RichTextEditor.AlignRight />
        </RichTextEditor.ControlsGroup>

        <RichTextEditor.ControlsGroup>
          <RichTextEditor.ColorPicker colors={TEXT_COLORS} />
          <RichTextEditor.UnsetColor />
          <RichTextEditor.Highlight />
        </RichTextEditor.ControlsGroup>

        <RichTextEditor.ControlsGroup>
          <RichTextEditor.Link />
          <RichTextEditor.Unlink />
        </RichTextEditor.ControlsGroup>

        {onAnnotateImage ? (
          <Tooltip label={t("taskForm.annotateImageHint")} disabled={selectedImage !== null} withinPortal zIndex={400}>
            {/* The wrapper keeps the tooltip working while the button is disabled. */}
            <span>
              <Button
                size="xs"
                variant="default"
                type="button"
                disabled={!selectedImage}
                onClick={() => {
                  if (selectedImage) onAnnotateImage(selectedImage);
                }}
              >
                {t("taskForm.annotateImage")}
              </Button>
            </span>
          </Tooltip>
        ) : null}

        {extraToolbar ? (
          <Group gap={6} wrap="wrap">
            {extraToolbar}
          </Group>
        ) : null}
      </RichTextEditor.Toolbar>
      ) : null}

      <RichTextEditor.Content mih={220} />
    </RichTextEditor>
  );
}
