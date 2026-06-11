/** Shared GTFS time + service-calendar helpers (server side). */

const TZ = "Asia/Kuala_Lumpur";

export interface MalaysiaNow {
  /** "HH:MM:SS", 24h. */
  nowStr: string;
  /** "YYYYMMDD". */
  yyyymmdd: string;
  /** Day of week, 0=Sun..6=Sat. */
  dow: number;
}

/** Current wall-clock time in Malaysia, split for GTFS comparisons. */
export function malaysiaNow(): MalaysiaNow {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dowMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  let hh = get("hour");
  if (hh === "24") hh = "00"; // some locales render midnight as 24
  return {
    nowStr: `${hh}:${get("minute")}:${get("second")}`,
    yyyymmdd: `${get("year")}${get("month")}${get("day")}`,
    dow: dowMap[get("weekday")] ?? new Date().getDay(),
  };
}

/** A GTFS calendar row (day flags as 0/1 ints, dates as YYYYMMDD strings). */
export interface CalendarRow {
  serviceId: string;
  mon: number | null;
  tue: number | null;
  wed: number | null;
  thu: number | null;
  fri: number | null;
  sat: number | null;
  sun: number | null;
  startDate: string | null;
  endDate: string | null;
}

/** A GTFS calendar_dates row (per-date exception). */
export interface CalendarDateRow {
  serviceId: string;
  date: string; // YYYYMMDD
  exceptionType: number | null; // 1 = added, 2 = removed
}

/**
 * Service IDs running on the given Malaysia date. Applies calendar.txt weekday
 * flags + date range, then overlays calendar_dates exceptions for that date
 * (type 1 adds a service, type 2 removes it) — so public-holiday timetables are
 * reflected. Pass an empty `exceptions` array to ignore them.
 */
export function activeServiceIds(
  cal: CalendarRow[],
  now: Pick<MalaysiaNow, "yyyymmdd" | "dow">,
  exceptions: CalendarDateRow[] = [],
): string[] {
  const { yyyymmdd, dow } = now;
  const active = new Set(
    cal
      .filter((c) => {
        const runsToday =
          (dow === 0 && c.sun === 1) ||
          (dow === 1 && c.mon === 1) ||
          (dow === 2 && c.tue === 1) ||
          (dow === 3 && c.wed === 1) ||
          (dow === 4 && c.thu === 1) ||
          (dow === 5 && c.fri === 1) ||
          (dow === 6 && c.sat === 1);
        if (!runsToday) return false;
        if (c.startDate && yyyymmdd < c.startDate) return false;
        if (c.endDate && yyyymmdd > c.endDate) return false;
        return true;
      })
      .map((c) => c.serviceId),
  );
  for (const e of exceptions) {
    if (e.date !== yyyymmdd) continue;
    if (e.exceptionType === 1) active.add(e.serviceId);
    else if (e.exceptionType === 2) active.delete(e.serviceId);
  }
  return [...active];
}

/** "HH:MM:SS" (GTFS hours may exceed 24) → seconds since midnight, or null. */
export function secOfDay(t: string | null | undefined): number | null {
  if (!t) return null;
  const [h, m, s] = t.split(":").map(Number);
  if ([h, m, s].some((n) => Number.isNaN(n))) return null;
  return h * 3600 + m * 60 + (s || 0);
}

/** Seconds-since-midnight → zero-padded "HH:MM:SS" (hours may exceed 24). */
export function hmsOfSec(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(h)}:${p(m)}:${p(s)}`;
}

/** A headway window from frequencies.txt, in seconds-since-midnight. */
export interface FrequencyWindow {
  startSec: number;
  endSec: number;
  headwaySec: number;
}

/**
 * Expand a headway-based (frequencies.txt) trip into concrete departure times
 * (seconds since midnight) for one stop, keeping only those within
 * [fromSec, toSec]. `stopOffsetSec` is the stop's departure minus the trip's
 * first-stop departure in the template, so each replicated trip (starting every
 * `headwaySec` from `startSec`) reaches this stop at `start + offset`.
 */
export function expandFrequencyTimes(
  stopOffsetSec: number,
  windows: FrequencyWindow[],
  fromSec: number,
  toSec: number,
  max = 40,
): number[] {
  const out: number[] = [];
  const sorted = [...windows].sort((a, b) => a.startSec - b.startSec);
  for (const w of sorted) {
    if (w.headwaySec <= 0 || w.endSec <= w.startSec) continue;
    for (let s = w.startSec; s < w.endSec; s += w.headwaySec) {
      const actual = s + stopOffsetSec;
      if (actual < fromSec) continue;
      if (actual > toSec) break; // ascending within a window
      out.push(actual);
      if (out.length >= max) return out;
    }
  }
  return out;
}
