import { Direction } from "@/types/gtfs";
import { Stop } from "@/types/stop";
import { COLORS } from "../constants";
import { LatLng } from "./types";

export const PASSED_STOP_COLOR = COLORS.stale;

export const stopPosition = (stop: Stop | undefined): LatLng | null =>
  stop && stop.lat != null && stop.lon != null
    ? { lat: stop.lat, lng: stop.lon }
    : null;

export const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
  });

// Epoch seconds → "DD/MM HH:MM", the panel's date (see servicePeriodStatus) and time (see hhmm) formats.
export const dateTimeShort = (sec: number): string => {
  const d = new Date(sec * 1000);
  const date = `${String(d.getDate()).padStart(2, "0")}/${String(
    d.getMonth() + 1,
  ).padStart(2, "0")}`;
  const time = d.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
  });
  return `${date} ${time}`;
};

// The currently-active period, else the first. undefined with no periods (open-ended).
export function disruptionWindow(
  periods: { end?: number; start?: number }[],
): { end?: number; start?: number } | undefined {
  if (!periods.length) return undefined;
  const nowSec = Date.now() / 1000;
  return (
    periods.find(
      (p) =>
        (p.start == null || p.start <= nowSec) &&
        (p.end == null || nowSec <= p.end),
    ) ?? periods[0]
  );
}

export const routeBase = (r: string) => r.replace(/\D.*$/, ""); // "3a" → "3"

export const directionLabels: Record<Direction, string> = {
  [Direction.Inbound]: "Inbound",
  [Direction.Outbound]: "Outbound",
};

const DAY_ABBR = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Weekday bitmask (bit0=Mon … bit6=Sun) → compact label: 127→"Daily", 31→"Weekdays", 96→"Weekends",
// 7→"Mon–Wed", 103→"Mon–Wed, Weekends", 0→"".
export function formatDays(mask: number): string {
  if (!mask) return "";
  if ((mask & 0b1111111) === 0b1111111) return "Daily";
  const days: number[] = [];
  for (let i = 0; i < 7; i++) if (mask & (1 << i)) days.push(i);
  // A full Mon–Fri or Sat–Sun run gets a name.
  const runLabel = (start: number, end: number): string => {
    if (start === 0 && end === 4) return "Weekdays";
    if (start === 5 && end === 6) return "Weekends";
    return start === end
      ? DAY_ABBR[start]
      : `${DAY_ABBR[start]}–${DAY_ABBR[end]}`;
  };
  const parts: string[] = [];
  let start = days[0];
  let prev = days[0];
  for (let k = 1; k <= days.length; k++) {
    const d = days[k];
    if (d === prev + 1) {
      prev = d;
      continue;
    }
    parts.push(runLabel(start, prev));
    start = prev = d;
  }
  return parts.join(", ");
}

// Today's Melbourne date as YYYYMMDD, for GTFS validity windows (Melbourne calendar days). "en-CA"
// formats the parts as numbers, read by type.
const MELB_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Australia/Melbourne",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function melbTodayStr(now: Date = new Date()): string {
  const p = Object.fromEntries(
    MELB_DATE_FMT.formatToParts(now).map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}`;
}

// A service validity window (YYYYMMDD) against today, for the panel's period chip: expired → the date it
// stopped, upcoming → the start date, active → the expiry. DD/MM, no year. null with no window.
//
// Expired still returns a date: route 19a's Brunswick Rd → Flinders Street pattern holds seven one-day
// timetables (13 and 21-26 August), so its all-time mask reads "Daily" though nothing has run since 26
// August. Only this chip can say the days are historical.
export function servicePeriodStatus(
  from: string | null | undefined,
  to: string | null | undefined,
  today: string,
): { date: string; ended: boolean; starting: boolean } | null {
  const dm = (d: string) => `${d.slice(6, 8)}/${d.slice(4, 6)}`;
  if (to && to < today) return { starting: false, ended: true, date: dm(to) }; // expired
  if (from && from > today)
    return { starting: true, ended: false, date: dm(from) }; // upcoming
  if (to) return { starting: false, ended: false, date: dm(to) }; // active
  return null;
}

// GTFS date (YYYYMMDD) + time (HH:MM[:SS], hours may exceed 24) → local Date, rolling hours ≥ 24 into the
// following day(s).
export function parseDateTime(
  date?: string | null,
  time?: string | null,
): Date | null {
  if (!date && !time) return null;

  let year = 1970;
  let month = 0;
  let day = 1;

  if (date) {
    year = Number(date.slice(0, 4)) || year;
    month = (Number(date.slice(4, 6)) || 1) - 1;
    day = Number(date.slice(6, 8)) || day;
  }

  let hours = 0;
  let minutes = 0;
  let seconds = 0;

  if (time) {
    const [hStr = "0", mStr = "0", sStr = "0"] = time.split(":");

    const rawHours = Number(hStr) || 0;
    const extraDays = Math.floor(rawHours / 24);

    hours = rawHours % 24;
    minutes = Number(mStr) || 0;
    seconds = Number(sStr) || 0;

    const result = new Date(year, month, day, hours, minutes, seconds);
    result.setDate(result.getDate() + extraDays);

    return result;
  }

  return new Date(year, month, day, 0, 0, 0);
}
