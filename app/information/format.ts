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

// Epoch seconds → "DD/MM HH:MM", matching the panel's date (DD/MM, see servicePeriodStatus) and time
// (HH:MM 24-hour, see hhmm) conventions. Used for disruption windows.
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

// The window to show for a disruption: the currently-active period, else the first. undefined when there
// are no periods (open-ended / always active).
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

export const routeBase = (r: string) => r.replace(/\D.*$/, ""); // "3a" → "3" (drop the variant suffix)

export const directionLabels: Record<Direction, string> = {
  [Direction.Inbound]: "Inbound",
  [Direction.Outbound]: "Outbound",
};

const DAY_ABBR = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Render a weekday bitmask (bit0=Mon … bit6=Sun) as a compact label, collapsing consecutive runs and
// naming the common ones: 127→"Daily", 31→"Weekdays", 96→"Weekends", 7→"Mon–Wed", 103→"Mon–Wed,
// Weekends", 0→"".
export function formatDays(mask: number): string {
  if (!mask) return "";
  if ((mask & 0b1111111) === 0b1111111) return "Daily";
  const days: number[] = [];
  for (let i = 0; i < 7; i++) if (mask & (1 << i)) days.push(i);
  // Label one consecutive run [start…end] (Mon=0 … Sun=6): a full Mon–Fri or Sat–Sun run gets a name.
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

// Today's Melbourne date as YYYYMMDD — for comparing GTFS validity windows client-side (the timetable's
// dates are Melbourne calendar days). Locale "en-CA" formats parts as numbers; we read them by type.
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

// Classify a service validity window (YYYYMMDD start/end) against today for the panel's period chip:
//   • expired  (end before today)      → { ended: true,  date } — show the date it stopped running
//   • upcoming (start after today)     → { starting: true, date } — show the start date
//   • active   (running now)           → { starting: false, ended: false, date } — show the expiry
// Dates render DD/MM (no year). null when there's no window, or nothing useful to show.
//
// An expired window used to return null, hiding the chip — which left the panel asserting the variant's
// weekday footprint with nothing to say that footprint is historical. Route 19a's Brunswick Rd → Flinders
// Street pattern read "Daily" beside an empty Services board: it holds seven one-day timetables (13, 21,
// 22, 23, 24, 25 and 26 August), one per weekday, so its all-time mask covers all seven days while
// nothing has run on it since 26 August. The days chip is true about the past; only this chip can say so.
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

// GTFS date (YYYYMMDD) + time (HH:MM[:SS], hours may exceed 24 for after-midnight runs) →
// a local Date. Rolls hours ≥ 24 into the following day(s).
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
