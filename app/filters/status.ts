import { Status } from "../components/StatusDot";
import { Variant } from "./types";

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

export function melbNow(now: number): { weekday: number; minute: number } {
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

// Evaluate a variant's SERVICE-day timetable against the current physical instant. Departures are
// minutes-since-service-midnight and may exceed 1440 (a 25:14 trip is 1514 on its service day), so we
// compare against two service-day frames: today (offset = minute) and yesterday (offset = minute+1440,
// catching its after-midnight tail). A departure is `running` when the current offset is within its
// [dep, dep+durMin) run, else `upcoming` when it hasn't departed yet (dep ≥ offset). `scheduledToday`
// is whether today's service day has any departures (used only for the live LIVE/UNSCHEDULED split).
function evalTimetable(
  departures: number[][],
  weekday: number,
  minute: number,
  durMin: number,
): { running: boolean; upcoming: boolean; scheduledToday: boolean } {
  let running = false;
  let upcoming = false;
  const frames = [
    { day: weekday, offset: minute },
    { day: (weekday + 6) % 7, offset: minute + MINUTES_PER_DAY },
  ];
  for (const { day, offset } of frames) {
    for (const dep of departures[day] ?? []) {
      if (durMin > 0 && dep <= offset && offset < dep + durMin) running = true;
      else if (dep >= offset) upcoming = true;
    }
  }
  return {
    running,
    upcoming,
    scheduledToday: (departures[weekday] ?? []).length > 0,
  };
}

// A variant's status dot, from its live vehicles + its timetable relative to `now` (priority order):
//   • live vehicle on a scheduled variant           → LIVE       (green, glow)
//   • a scheduled trip is mid-journey, no vehicle    → RUNNING    (green, no glow)
//   • live vehicle but the variant isn't scheduled   → UNSCHEDULED(amber) — e.g. an extra/added service
//   • a trip still departs later today               → SCHEDULED  (grey)
//   • nothing left today                             → INACTIVE   (dim)
// Variants with no loaded timetable (patternless synthetic shapes, or before the schedule loads) fall
// back to the weekday mask (`days`): they can't tell upcoming from ongoing, so a variant that runs today
// reads SCHEDULED, else INACTIVE. A patterned variant with a loaded-but-empty timetable is NOT a fallback
// case — an empty date-accurate timetable means it genuinely isn't running this week ⇒ INACTIVE.
export function variantStatus(
  variant: Variant,
  liveShapeIds: Set<string>,
  now: number,
): Status {
  const live = variant.shapeIds.some((id) => liveShapeIds.has(id));
  const { weekday, minute } = melbNow(now);

  if (!variant.hasSchedule) {
    const runsToday = (variant.days & (1 << weekday)) !== 0;
    if (live) return runsToday ? Status.LIVE : Status.UNSCHEDULED;
    return runsToday ? Status.SCHEDULED : Status.INACTIVE;
  }

  const durMin = Math.ceil(variant.duration / 60);
  const { running, upcoming } = evalTimetable(
    variant.departures,
    weekday,
    minute,
    durMin,
  );

  // A live vehicle is LIVE when the variant has a service that TOUCHES today — running now, or any trip
  // on today's service day, or yesterday's after-midnight tail (ranToday). That last case matters for a
  // late-running trip that spilled past midnight (e.g. a Saturday 31:45 service still tracking on Sunday
  // morning, its window just closed): it's a scheduled service, not an off-schedule extra. Only a live
  // vehicle on a variant with NO service touching today is UNSCHEDULED. Mirrors the Services board, which
  // surfaces that same trip via its yesterday frame.
  if (live)
    return running || ranToday(variant, now) ? Status.LIVE : Status.UNSCHEDULED;
  if (running) return Status.RUNNING;
  if (upcoming) return Status.SCHEDULED;
  return Status.INACTIVE;
}

// Does a weekly service-day timetable have any trip that TOUCHES today — a departure on today's GTFS
// service day (incl. its 24:00+ late trips), or yesterday's after-midnight tail that physically ran this
// morning? Ignores whether trips have already departed (a service earlier today still counts, "ran
// today"). Feeds variantStatus below — it's what separates a variant that simply isn't running right
// now from one with no service today at all.
function departuresRunToday(departures: number[][], now: number): boolean {
  const { weekday } = melbNow(now);
  if ((departures[weekday] ?? []).length > 0) return true;
  return (departures[(weekday + 6) % 7] ?? []).some(
    (dep) => dep >= MINUTES_PER_DAY,
  );
}

// A variant's "ran today". Patternless variants (no loaded timetable) can't be judged, so they're
// treated as running.
function ranToday(variant: Variant, now: number): boolean {
  return variant.hasSchedule
    ? departuresRunToday(variant.departures, now)
    : true;
}

// The parent row's status = the highest-priority state among its variants. The Status enum is ordered
// by priority (LIVE=0 … INACTIVE=4), so the minimum wins. INACTIVE when there are no variants.
export function routeStatus(
  variants: Variant[],
  liveShapeIds: Set<string>,
  now: number,
): Status {
  return variants.reduce(
    (best, v) => Math.min(best, variantStatus(v, liveShapeIds, now)),
    Status.INACTIVE,
  );
}
