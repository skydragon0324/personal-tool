import type { ReactNode } from "react";

import { t } from "@/i18n";

import { ACCENTS, type ColorName } from "../editor/colors";
import { iconName, type BlockIcon } from "../editor/icons";
import { CheckIcon, ClipIcon, CodeIcon, FileIcon, ImageIcon } from "./doc-icons";

// Small pictures of what each item of the "/" menu adds. Screen readers get the description.

function Lines({ widths }: { widths: number[] }) {
  return (
    <span className="doc-preview-lines">
      {widths.map((width, index) => (
        <span key={index} style={{ width: `${width}%` }} />
      ))}
    </span>
  );
}

function List({ marks }: { marks: ReactNode[] }) {
  return (
    <span className="doc-preview-list">
      {marks.map((mark, index) => (
        <span key={index}>
          {mark}
          <Lines widths={[[85, 60, 72][index % 3]]} />
        </span>
      ))}
    </span>
  );
}

export function SectionPreview({ color, icon }: { color: ColorName | null; icon: BlockIcon | null }) {
  return (
    <span
      className="doc-banner doc-preview-section"
      data-icon={icon ?? undefined}
      style={color ? ({ "--doc-color": ACCENTS[color] } as React.CSSProperties) : undefined}
    >
      <strong>{icon ? iconName(icon) : t("docEditor.card")}</strong>
      <Lines widths={[95, 80, 60]} />
    </span>
  );
}

export function ColumnsPreview({ count }: { count: number }) {
  return (
    <span className="doc-preview-columns">
      {Array.from({ length: count }, (_, index) => (
        <span key={index}>
          <Lines widths={[90, 70, 80]} />
        </span>
      ))}
    </span>
  );
}

const box = (checked: boolean) => (
  <span className={`doc-preview-box ${checked ? "is-checked" : ""}`}>
    {checked ? <CheckIcon size={10} /> : null}
  </span>
);

/** By the item's id. */
const PREVIEWS: Record<string, () => ReactNode> = {
  text: () => <Lines widths={[100, 90, 95, 55]} />,
  bulletList: () => <List marks={["•", "•", "•"]} />,
  orderedList: () => <List marks={["1.", "2.", "3."]} />,
  taskList: () => <List marks={[box(true), box(false), box(false)]} />,
  toggle: () => (
    <span className="doc-preview-list">
      <span>
        ▾ <Lines widths={[60]} />
      </span>
      <span style={{ paddingLeft: "1.2rem" }}>
        <Lines widths={[90, 70]} />
      </span>
    </span>
  ),
  blockquote: () => (
    <span className="doc-preview-quote">
      <Lines widths={[95, 70]} />
    </span>
  ),
  pullQuote: () => (
    <span className="doc-preview-center">
      <span className="text-xl font-bold">“ ”</span>
      <Lines widths={[80, 50]} />
    </span>
  ),
  codeBlock: () => (
    <span className="doc-preview-code">
      <CodeIcon />
      <Lines widths={[70, 90, 40]} />
    </span>
  ),
  table: () => (
    <span className="doc-preview-table">
      {Array.from({ length: 9 }, (_, index) => (
        <span key={index}>
          <Lines widths={[index < 3 ? 80 : 60]} />
        </span>
      ))}
    </span>
  ),
  image: () => (
    <span className="doc-preview-image">
      <ImageIcon size={34} />
    </span>
  ),
  file: () => (
    <span className="doc-preview-chip">
      <ClipIcon /> <Lines widths={[100]} />
    </span>
  ),
  divider: () => (
    <>
      <Lines widths={[90, 60]} />
      <span className="my-3 block h-px bg-[var(--app-text-muted)]" />
      <Lines widths={[80, 70]} />
    </>
  ),
  button: () => <span className="doc-preview-button">{t("docEditor.button")}</span>,
  contents: () => (
    <span className="doc-preview-list">
      <span>
        <Lines widths={[60]} />
      </span>
      <span style={{ paddingLeft: "1rem" }}>
        <Lines widths={[70]} />
      </span>
      <span style={{ paddingLeft: "1rem" }}>
        <Lines widths={[50]} />
      </span>
    </span>
  ),
  synced: () => (
    <span className="doc-preview-synced">
      <Lines widths={[95, 75, 50]} />
    </span>
  ),
  task: () => (
    <span className="doc-preview-chip">
      {box(false)} <Lines widths={[100]} />
    </span>
  ),
  page: () => (
    <span className="doc-preview-chip">
      <FileIcon /> <Lines widths={[100]} />
    </span>
  ),
  subpage: () => (
    <span className="doc-preview-chip">
      <FileIcon /> <Lines widths={[100]} />
    </span>
  ),
};

export function blockPreview(id: string): ReactNode {
  const heading = /^heading([1-4])$/.exec(id);
  if (heading) {
    return (
      <>
        <strong className="mb-2 block" style={{ fontSize: `${1.75 - Number(heading[1]) * 0.2}rem` }}>
          {t("docEditor.heading", { level: heading[1] })}
        </strong>
        <Lines widths={[95, 80]} />
      </>
    );
  }
  return PREVIEWS[id]?.() ?? null;
}
