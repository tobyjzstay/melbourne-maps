import { Direction, Stop } from "@/types/gtfs";
import { COLORS } from "../constants";
import { LatLng } from "./types";

export const PASSED_STOP_COLOR = COLORS.stale;

export const stopPosition = (stop: Stop | undefined): LatLng | null =>
  stop && stop.stop_lat != null && stop.stop_lon != null
    ? { lat: stop.stop_lat, lng: stop.stop_lon }
    : null;

export const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: false,
  });

export const routeBase = (r: string) => r.replace(/\D.*$/, ""); // "3a" → "3" (drop the variant suffix)

export const directionLabels: Record<Direction, string> = {
  [Direction.Inbound]: "Inbound",
  [Direction.Outbound]: "Outbound",
};

const DAY_ABBR = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Render a weekday bitmask (bit0=Mon … bit6=Sun) as a compact label, collapsing
// consecutive runs: 127→"Daily", 31→"Mon–Fri", 96→"Sat, Sun", 0→"".
export function formatDays(mask: number): string {
  if (!mask) return "";
  if ((mask & 0b1111111) === 0b1111111) return "Daily";
  const days: number[] = [];
  for (let i = 0; i < 7; i++) if (mask & (1 << i)) days.push(i);
  const parts: string[] = [];
  let start = days[0];
  let prev = days[0];
  for (let k = 1; k <= days.length; k++) {
    const d = days[k];
    if (d === prev + 1) {
      prev = d;
      continue;
    }
    parts.push(
      start === prev ? DAY_ABBR[start] : `${DAY_ABBR[start]}–${DAY_ABBR[prev]}`,
    );
    start = prev = d;
  }
  return parts.join(", ");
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
