import { monthName } from "@/lib/format";

export type RangeMode = "daily" | "weekly" | "monthly";

export interface DateRange {
  from: Date;
  to: Date;
  label: string;
}

export function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function endOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

export function addDays(d: Date, days: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + days);
  return x;
}

function shortDate(d: Date): string {
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function fullDate(d: Date): string {
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Period containing `anchor`: that day, its Mon–Sun week, or its calendar month. */
export function periodFor(mode: RangeMode, anchor: Date): DateRange {
  if (mode === "daily") {
    return {
      from: startOfDay(anchor),
      to: endOfDay(anchor),
      label: fullDate(anchor),
    };
  }
  if (mode === "weekly") {
    const day = startOfDay(anchor);
    // Monday = start of week (getDay: 0 Sun … 6 Sat)
    const monday = addDays(day, -((day.getDay() + 6) % 7));
    const sunday = addDays(monday, 6);
    const sameYear = monday.getFullYear() === sunday.getFullYear();
    return {
      from: monday,
      to: endOfDay(sunday),
      label: sameYear
        ? `${shortDate(monday)} – ${fullDate(sunday)}`
        : `${fullDate(monday)} – ${fullDate(sunday)}`,
    };
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  return {
    from: startOfDay(first),
    to: endOfDay(last),
    label: `${monthName(anchor)} ${anchor.getFullYear()}`,
  };
}

/** Move the anchor one period forward/back. */
export function shiftAnchor(mode: RangeMode, anchor: Date, dir: 1 | -1): Date {
  if (mode === "daily") return addDays(anchor, dir);
  if (mode === "weekly") return addDays(anchor, dir * 7);
  const x = new Date(anchor);
  x.setDate(1);
  x.setMonth(x.getMonth() + dir);
  return x;
}

export type ReportPreset = "today" | "last7" | "thisMonth" | "lastMonth";

export function presetRange(preset: ReportPreset, now = new Date()): DateRange {
  switch (preset) {
    case "today":
      return periodFor("daily", now);
    case "last7": {
      const from = startOfDay(addDays(now, -6));
      return {
        from,
        to: endOfDay(now),
        label: `${shortDate(from)} – ${fullDate(now)}`,
      };
    }
    case "thisMonth":
      return periodFor("monthly", now);
    case "lastMonth": {
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      return periodFor("monthly", prev);
    }
  }
}
