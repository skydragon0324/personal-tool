import { setActiveLanguage } from "@/i18n";

import {
  formatDisplayDate,
  formatLongDate,
  formatRecentDateTime,
  formatTaskPeriod,
  formatTimeAgo,
  greetingForName,
} from "./dates";

describe("en-US date formatting", () => {
  it("formats card dates with weekday and month names", () => {
    expect(formatDisplayDate("2026-08-19")).toBe("Wed, Aug 19");
  });

  it("formats long dates in English", () => {
    expect(formatLongDate("2026-08-01")).toBe("Aug 1, 2026");
  });

  it("shows one date when the task period is a single day", () => {
    expect(formatTaskPeriod("2026-08-20", "2026-08-20")).toBe("Thu, Aug 20");
  });

  it("shows start and due when the period spans days", () => {
    expect(formatTaskPeriod("2026-08-18", "2026-08-22")).toBe("Tue, Aug 18 – Sat, Aug 22");
  });

  it("greets by time of day", () => {
    expect(greetingForName("Ada", 8)).toBe("Good morning, Ada");
    expect(greetingForName("Ada", 13)).toBe("Good afternoon, Ada");
    expect(greetingForName("Ada", 20)).toBe("Good evening, Ada");
  });
});

describe("how long ago something was", () => {
  const now = new Date(2026, 4, 20, 10, 30);
  const at = (day: number, hour: number, minute = 0) =>
    new Date(2026, 4, day, hour, minute).toISOString();

  afterEach(() => setActiveLanguage("en"));

  it("says today and yesterday by the calendar, not by 24 hours", () => {
    expect(formatRecentDateTime(at(20, 9, 18), now)).toMatch(/^Today 9:18.AM$/);
    expect(formatRecentDateTime(at(19, 23, 59), now)).toMatch(/^Yesterday 11:59.PM$/);
    expect(formatRecentDateTime(at(18, 23, 59), now)).toMatch(/^May 18, 2026/);
    expect(formatRecentDateTime("not a date", now)).toBe("not a date");
  });

  it("says how long ago something was", () => {
    expect(formatTimeAgo(at(20, 10, 30), "long", now)).toBe("Now");
    // The server's clock is ahead.
    expect(formatTimeAgo(at(20, 10, 33), "long", now)).toBe("Now");
    expect(formatTimeAgo(at(20, 10, 20), "long", now)).toBe("10 minutes ago");
    expect(formatTimeAgo(at(20, 8, 15), "long", now)).toBe("2 hours ago");
    expect(formatTimeAgo(at(19, 20), "long", now)).toBe("Yesterday");
    expect(formatTimeAgo(at(17, 1), "long", now)).toBe("3 days ago");
    expect(formatTimeAgo(new Date(2026, 1, 3).toISOString(), "long", now)).toBe("Feb 3, 2026");
    expect(formatTimeAgo(at(20, 10, 20), "narrow", now)).toBe("10m ago");
    expect(formatTimeAgo("not a date", "long", now)).toBe("not a date");
  });

  it("uses the app's language", () => {
    setActiveLanguage("zh");
    expect(formatTimeAgo(at(19, 20), "long", now)).toBe("昨天");
  });
});
