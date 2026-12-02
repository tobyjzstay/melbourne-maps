
import { bestStatus, Status, statusOf } from "../lib/status";
import { Variant, VariantSchedule } from "./types";

const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

const MINUTES_PER_DAY = 1440;

// Melbourne weekday (0=Mon … 6=Sun) and minutes-since-midnight, the clock Variant.departures is in. Not
// holiday-aware, matching pat_days. Hoisted because melbNow runs once per variant per tick.
const MELB_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Australia/Melbourne",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function melbNow(now: number): { minute: number; weekday: number } {
  const parts = MELB_FMT.formatToParts(new Date(now));
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === "weekday") weekday = WEEKDAY_INDEX[part.value] ?? 0;
    else if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
  }
  return { weekday, minute: hour * 60 + minute };
}

// Departures are minutes since service midnight and may exceed 1440 (25:14 is 1514), so each is checked
// in two frames: today (offset = minute) and yesterday (offset = minute + 1440, its after-midnight
// tail).
//
// Each pattern is measured against its own duration. Under the longest member's, Warrnambool's 19:25
// (192 min, in at 22:37) still read as running at 22:53 because a 215-minute member shared the variant.
function runningNow(
  schedules: VariantSchedule[],
  weekday: number,
  minute: number,
): boolean {
  const frames = [
    { day: weekday, offset: minute },
    { day: (weekday + 6) % 7, offset: minute + MINUTES_PER_DAY },
  ];
  for (const { departures, duration } of schedules) {
    const durMin = Math.ceil(duration / 60);
    if (durMin <= 0) continue;
    for (const { day, offset } of frames)
      for (const dep of departures[day] ?? [])
        if (dep <= offset && offset < dep + durMin) return true;
  }
  return false;
}

/**
 * Gathers the evidence for statusOf. `liveShapeIds` is GTFS-R; `trackerShapeIds` is TramTracker,
 * already excluding trams parked at a layover, because the map hides those markers and the dot has to
 * agree.
 *
 * "Scheduled" means a trip touching today (see ranToday), including yesterday's after-midnight tail: a
 * trip that spilled past midnight is a scheduled service, not an off-schedule extra.
 *
 * Without a loaded timetable it falls back to the weekday mask, which can't tell mid-run from later
 * today, so it only claims running when a vehicle is actually on the variant.
 */
export function variantStatus(
  variant: Variant,
  liveShapeIds: Set<string>,
  trackerShapeIds: Set<string>,
  unplacedShapeIds: Set<string>,
  now: number,
): Status | null {
  const gtfsr = variant.shapeIds.some((id) => liveShapeIds.has(id));
  const tracker = variant.shapeIds.some((id) => trackerShapeIds.has(id));
  const unplaced = variant.shapeIds.some((id) => unplacedShapeIds.has(id));
  const { weekday, minute } = melbNow(now);

  if (!variant.hasSchedule) {
    const runsToday = (variant.days & (1 << weekday)) !== 0;
    return statusOf({ gtfsr, tracker, unplaced, scheduled: runsToday });
  }

  const running = runningNow(variant.schedules, weekday, minute);
  return statusOf({
    gtfsr,
    tracker,
    unplaced,
    scheduled: running || ranToday(variant, now),
    runningNow: running,
  });
}

// A trip on today's service day (incl. 24:00+ trips) or yesterday's after-midnight tail, departed or
// not. Separates "not running right now" from "no service today". Patternless variants count as
// running.
function ranToday(variant: Variant, now: number): boolean {
  if (!variant.hasSchedule) return true;
  const { weekday } = melbNow(now);
  return variant.schedules.some(
    ({ departures }) =>
      (departures[weekday] ?? []).length > 0 ||
      (departures[(weekday + 6) % 7] ?? []).some(
        (dep) => dep >= MINUTES_PER_DAY,
      ),
  );
}


/**
 * A route's dot from its schedule summary, for a row whose shapes haven't been fetched (most of the
 * list): the variantStatus rule read off first-and-last departures, in the same two service-day frames,
 * so a route whose last trip departs at 24:40 is still running at 00:30.
 *
 * It can't see a gap: a peak-only route reads as running at noon. That's why the per-variant dots take
 * over once a row is opened.
 */
export function routeScheduleStatus(
  schedule: { duration: number; first: number[]; last: number[] } | undefined,
  /** GTFS-R or TramTracker, which statusOf doesn't tell apart (see SyncSections.routes). */
  running: boolean,
  unplaced: boolean,
  now: number,
): Status | null {
  // As variantStatus does for a patternless variant: only running when a vehicle is on it.
  if (!schedule)
    return statusOf({ gtfsr: running, unplaced, scheduled: running });
  const { weekday, minute } = melbNow(now);
  const frames = [
    { day: weekday, offset: minute },
    { day: (weekday + 6) % 7, offset: minute + MINUTES_PER_DAY },
  ];
  let runsNow = false;
  let ranToday = false;
  for (const { day, offset } of frames) {
    const first = schedule.first[day] ?? -1;
    const last = schedule.last[day] ?? -1;
    if (first < 0) continue;
    ranToday = true;
    if (offset >= first && offset < last + Math.max(1, schedule.duration))
      runsNow = true;
  }
  return statusOf({
    gtfsr: running,
    unplaced,
    scheduled: ranToday,
    runningNow: runsNow,
  });
}

/** The parent row's dot: the highest-priority status among its variants, or none. */
export function routeStatus(
  variants: Variant[],
  liveShapeIds: Set<string>,
  trackerShapeIds: Set<string>,
  unplacedShapeIds: Set<string>,
  now: number,
): Status | null {
  return bestStatus(
    variants.map((variant) =>
      variantStatus(
        variant,
        liveShapeIds,
        trackerShapeIds,
        unplacedShapeIds,
        now,
      ),
    ),
  );
}
