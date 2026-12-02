import { Icon, type IconProps } from "@/features/board/components/board-ui-icons";

export const FileIcon = (props: IconProps) => (
  <Icon {...props}><path d="M6 3h8l4 4v14H6ZM14 3v4h4" /></Icon>
);
export const HistoryIcon = (props: IconProps) => (
  <Icon {...props}><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7.5V12l3 2" /></Icon>
);
export const BackIcon = (props: IconProps) => (
  <Icon {...props}><path d="M9 6 4 11l5 5M4 11h10a6 6 0 0 1 6 6v1" /></Icon>
);
export const EyeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
  </Icon>
);
export const UploadIcon = (props: IconProps) => (
  <Icon {...props}><path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4" /></Icon>
);
export const CommentIcon = (props: IconProps) => (
  <Icon {...props}><path d="M4 5h16v11H11l-5 4v-4H4Z" /></Icon>
);
export const CheckIcon = (props: IconProps) => (
  <Icon {...props}><path d="m5 12.5 4.5 4.5L19 7.5" /></Icon>
);

// Blocks

export const TextIcon = (props: IconProps) => (
  <Icon {...props}><path d="M5 6V4h14v2M12 4v16M9 20h6" /></Icon>
);
export const HeadingIcon = (props: IconProps) => (
  <Icon {...props}><path d="M6 4v16M18 4v16M6 12h12" /></Icon>
);
export const BulletsIcon = (props: IconProps) => (
  <Icon {...props}><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" /></Icon>
);
export const NumbersIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 6h10M10 12h10M10 18h10M3.5 5 5 4v5M3.5 15.5c.5-1.5 3-1 2.5.5L3.5 19H6" />
  </Icon>
);
export const ChecklistIcon = (props: IconProps) => (
  <Icon {...props}><path d="m3.5 6.5 1.5 1.5 3-3M3.5 16.5 5 18l3-3M12 7h8M12 17h8" /></Icon>
);
export const ToggleIcon = (props: IconProps) => (
  <Icon {...props}><path d="m5 6 3 3-3 3M12 9h8M12 15h8" /></Icon>
);
export const QuoteIcon = (props: IconProps) => (
  <Icon {...props}><path d="M5 5v14M10 8h10M10 12h10M10 16h6" /></Icon>
);
export const CodeIcon = (props: IconProps) => (
  <Icon {...props}><path d="m8 7-5 5 5 5M16 7l5 5-5 5" /></Icon>
);
export const SectionIcon = (props: IconProps) => (
  <Icon {...props}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9h10M7 13h6" /></Icon>
);
export const ColumnsIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3" y="4" width="7.5" height="16" rx="1.5" />
    <rect x="13.5" y="4" width="7.5" height="16" rx="1.5" />
  </Icon>
);
export const ImageIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="8.5" cy="9.5" r="1.5" />
    <path d="m4 18 5-5 3 3 4-4 4 4" />
  </Icon>
);
export const ClipIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.5 17a1.6 1.6 0 0 1-2.3-2.3L14.5 7.5" />
  </Icon>
);
export const DividerIcon = (props: IconProps) => (
  <Icon {...props}><path d="M3 12h18M7 6h10M7 18h10" /></Icon>
);
export const ButtonIcon = (props: IconProps) => (
  <Icon {...props}><rect x="3" y="7" width="18" height="10" rx="5" /><path d="M8 12h8" /></Icon>
);
export const SubpageIcon = (props: IconProps) => (
  <Icon {...props}><path d="M6 3h8l4 4v14H6ZM12 10v6M9 13h6" /></Icon>
);
