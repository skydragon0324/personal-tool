import { dateLocale, t } from "@/i18n";

/** Local calendar date as YYYY-MM-DD. */
export function todayISO(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Stable display format — pinned locale avoids SSR/client mismatches. */
export function formatDisplayDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.toLocaleDateString(dateLocale(), {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function formatRangeLabel(start: string, end: string): string {
  const startLabel = formatLongDate(start);
  if (start === end) return startLabel;
  return `${startLabel} – ${formatLongDate(end)}`;
}

export function formatLongDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.toLocaleDateString(dateLocale(), {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(dateLocale(), {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** How many midnights there were between the two, in local time. */
function daysBetween(earlier: Date, later: Date): number {
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((day(later) - day(earlier)) / 86_400_000);
}

/** Like "Today 9:18 AM" or "Yesterday 4:35 PM". Other days have their date. */
export function formatRecentDateTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const days = daysBetween(date, now);
  if (days !== 0 && days !== 1) return formatDateTime(iso);
  const time = date.toLocaleTimeString(dateLocale(), { hour: "numeric", minute: "2-digit" });
  return days === 0 ? t("dates.todayAt", { time }) : t("dates.yesterdayAt", { time });
}

/** Like "2 hours ago" or "Yesterday". "narrow" is like "2h ago". After 30 days, it is the date. */
export function formatTimeAgo(
  iso: string,
  style: "long" | "narrow" = "long",
  now = new Date(),
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  // The server's clock can be a little ahead.
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  const days = Math.max(0, daysBetween(date, now));
  if (days > 30) {
    return date.toLocaleDateString(dateLocale(), {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }
  const format = new Intl.RelativeTimeFormat(dateLocale(), { numeric: "auto", style });
  let text: string;
  if (minutes < 1) text = format.format(0, "second");
  else if (minutes < 60) text = format.format(-minutes, "minute");
  else if (days < 1) text = format.format(-Math.floor(minutes / 60), "hour");
  else text = format.format(-days, "day");
  return text.charAt(0).toLocaleUpperCase(dateLocale()) + text.slice(1);
}

export function formatWeekdayDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.toLocaleDateString(dateLocale(), {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function formatTaskPeriod(startDate: string, dueDate: string): string {
  if (startDate === dueDate) return formatDisplayDate(dueDate);
  return `${formatDisplayDate(startDate)} – ${formatDisplayDate(dueDate)}`;
}

export function greetingForName(name: string, hour = new Date().getHours()): string {
  const display = name.trim() || t("dates.greetingFallbackName");
  if (hour < 12) return t("dates.goodMorning", { name: display });
  if (hour < 17) return t("dates.goodAfternoon", { name: display });
  return t("dates.goodEvening", { name: display });
}
