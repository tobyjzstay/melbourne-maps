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

// Does the variant have a trip mid-journey right now? Its departures are per calendar weekday, so a
// trip that departs before midnight and is still running after it lives on yesterday's list — check
// both today's departures and yesterday's late ones that spill past midnight. `durMin` bounds the run.
function isRunningNow(
  departures: number[][],
  weekday: number,
  minute: number,
  durMin: number,
): boolean {
  if (durMin <= 0) return false;
  const today = departures[weekday] ?? [];
  for (const dep of today)
    if (dep <= minute && minute < dep + durMin) return true;
  const yesterday = departures[(weekday + 6) % 7] ?? [];
  for (const dep of yesterday)
    if (
      dep + durMin > MINUTES_PER_DAY &&
      minute < dep + durMin - MINUTES_PER_DAY
    )
      return true;
  return false;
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
  const today = variant.departures[weekday] ?? [];

  if (!variant.hasSchedule) {
    const runsToday = (variant.days & (1 << weekday)) !== 0;
    if (live) return runsToday ? Status.LIVE : Status.UNSCHEDULED;
    return runsToday ? Status.SCHEDULED : Status.INACTIVE;
  }

  const scheduledToday = today.length > 0;
  if (live) return scheduledToday ? Status.LIVE : Status.UNSCHEDULED;

  const durMin = Math.ceil(variant.duration / 60);
  if (isRunningNow(variant.departures, weekday, minute, durMin))
    return Status.RUNNING;
  if (today.some((dep) => dep >= minute)) return Status.SCHEDULED;
  return Status.INACTIVE;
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
