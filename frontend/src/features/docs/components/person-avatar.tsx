import { initials } from "@/features/board/utils/person";

import { personColor } from "../utils/live-session";

/** Someone's initials. Their name must be next to it, or be said in another way. */
export function PersonAvatar({
  name,
  id,
  online = false,
  size = 28,
}: {
  name: string;
  /** For their colour. Without it, the name decides. */
  id?: string;
  /** Adds a green dot. */
  online?: boolean;
  size?: number;
}) {
  return (
    <span
      aria-hidden
      className="relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.38),
        background: personColor(id ?? name),
      }}
    >
      {initials(name)}
      {online ? (
        <span className="absolute -bottom-px -right-px h-2.5 w-2.5 rounded-full border-2 border-solid border-[var(--app-surface)] bg-[#22a559]" />
      ) : null}
    </span>
  );
}
