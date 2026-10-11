import type { RouteSchedule } from "@/types/route";
import { Status } from "../components/StatusDot";
import { bestStatus, statusOf } from "../lib/status";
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

// Melbourne weekday (0=Mon … 6=Sun) and minutes-since-midnight for a timestamp — the clock the variant
// timetable (Variant.departures) is expressed in. Weekday-based (not holiday-aware), matching pat_days.
// One reusable formatter — melbNow runs once per variant per tick, so avoid rebuilding it each call.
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

// Is any of a variant's scheduled services mid-run at the current physical instant? Departures are
// minutes-since-service-midnight and may exceed 1440 (a 25:14 trip is 1514 on its service day), so each
// is compared against two service-day frames: today (offset = minute) and yesterday (offset =
// minute+1440, catching its after-midnight tail). A departure is running when the current offset is
// within its [dep, dep+durMin) window.
//
// Each pattern is measured against ITS OWN duration. Unioning a merged variant's departures under the
// longest member's duration kept the dot lit past the point a shorter member had arrived — the
// Warrnambool line's 19:25 down service (192 min, in at 22:37) still read as running at 22:53 because a
// 215-minute member shared the variant.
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
 * A variant's status dot — see statusOf for the rule; this only gathers the evidence.
 *
 * `liveShapeIds` is GTFS-R: shapes a reporting vehicle is on right now. `trackerShapeIds` is
 * TramTracker: shapes a swept tram is on, already excluding the ones parked at a layover, because the
 * map hides those markers and a dot has to agree with the map.
 *
 * "Scheduled" for a variant means its timetable has a trip touching today — running now, anything on
 * today's service day, or yesterday's after-midnight tail (ranToday). That last case matters for a trip
 * that spilled past midnight: it is a scheduled service, not an off-schedule extra. A live vehicle on a
 * variant with no service touching today is what UNSCHEDULED is for.
 *
 * Variants with no loaded timetable (patternless synthetic shapes, or before the schedule arrives) fall
 * back to the weekday mask: they cannot tell mid-run from later today, so they only ever claim to be
 * running when a vehicle is actually on them.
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

// Does any of a variant's patterns have a trip that TOUCHES today — a departure on today's GTFS service
// day (incl. its 24:00+ late trips), or yesterday's after-midnight tail that physically ran this
// morning? Ignores whether trips have already departed (a service earlier today still counts, "ran
// today"). It is what separates a variant that simply isn't running right now from one with no service
// today at all. Patternless variants (no loaded timetable) can't be judged, so they're treated as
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
 * One route group's schedule, merged from its members'.
 *
 * The server states a fact per route_id and says nothing about grouping, so the collapse is the
 * client's: earliest first, latest last, longest run. A group with nothing known is undefined, which
 * routeScheduleStatus reads as "no timetable" rather than "no service".
 */
export function mergeRouteSchedules(
  routeIds: readonly string[],
  schedules: Record<string, RouteSchedule> | null,
): RouteSchedule | undefined {
  if (!schedules) return undefined;
  let merged: RouteSchedule | undefined;
  for (const routeId of routeIds) {
    const schedule = schedules[routeId];
    if (!schedule) continue;
    if (!merged) {
      merged = {
        duration: schedule.duration,
        first: [...schedule.first],
        last: [...schedule.last],
      };
      continue;
    }
    merged.duration = Math.max(merged.duration, schedule.duration);
    for (let day = 0; day < 7; day++) {
      const first = schedule.first[day] ?? -1;
      const last = schedule.last[day] ?? -1;
      if (first >= 0)
        merged.first[day] =
          merged.first[day] < 0 ? first : Math.min(merged.first[day], first);
      if (last >= 0) merged.last[day] = Math.max(merged.last[day], last);
    }
  }
  return merged;
}

/**
 * A route's dot from its SCHEDULE SUMMARY rather than its variants — what a row shows before its
 * shapes have been fetched, which for most of the list is always.
 *
 * The same rule as variantStatus, read off first-and-last instead of the full timetable: a route has
 * service today when it has a first departure on this service day (or yesterday's last one is still
 * running), and is running now when the clock is inside [first, last + duration). Measured against
 * the same two service-day frames, so a route whose last trip departs at 24:40 is still running at
 * 00:30 the next morning.
 *
 * It cannot see a GAP — a peak-only route reads as running at noon. That is the summary's one lie
 * and the reason the per-variant dots take over once a row is opened; see RouteSchedule.
 */
export function routeScheduleStatus(
  schedule: { duration: number; first: number[]; last: number[] } | undefined,
  gtfsr: boolean,
  tracker: boolean,
  unplaced: boolean,
  now: number,
): Status | null {
  // Nothing known about when it runs — the same answer variantStatus gives a patternless variant:
  // only ever claim to be running when a vehicle is actually on it.
  if (!schedule)
    return statusOf({ gtfsr, tracker, unplaced, scheduled: gtfsr || tracker });
  const { weekday, minute } = melbNow(now);
  const frames = [
    { day: weekday, offset: minute },
    { day: (weekday + 6) % 7, offset: minute + MINUTES_PER_DAY },
  ];
  let running = false;
  let ranToday = false;
  for (const { day, offset } of frames) {
    const first = schedule.first[day] ?? -1;
    const last = schedule.last[day] ?? -1;
    if (first < 0) continue;
    ranToday = true;
    if (offset >= first && offset < last + Math.max(1, schedule.duration))
      running = true;
  }
  return statusOf({
    gtfsr,
    tracker,
    unplaced,
    scheduled: ranToday,
    runningNow: running,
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
