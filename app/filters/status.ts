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

// Bit for today's Melbourne weekday (bit0=Mon … bit6=Sun) — same convention as ShapeMeta.days /
// formatDays, so `variant.days & todayWeekdayBit()` tests whether the pattern runs today. Weekday-
// based (not holiday-aware); that's the only scheduling signal the client carries per variant.
export function todayWeekdayBit(): number {
  const wd = new Intl.DateTimeFormat("en-US", {
    timeZone: "Australia/Melbourne",
    weekday: "short",
  }).format(new Date());
  return 1 << (WEEKDAY_INDEX[wd] ?? 0);
}

// A variant's status, from the 2×2 of {scheduled today} × {has a live vehicle}:
//   scheduled + live → LIVE · scheduled, no vehicle → SCHEDULED
//   not scheduled, but a vehicle runs it → UNSCHEDULED · neither → INACTIVE.
export function variantStatus(
  variant: Variant,
  liveShapeIds: Set<string>,
  todayBit: number,
): Status {
  const scheduled = (variant.days & todayBit) !== 0;
  const live = variant.shapeIds.some((id) => liveShapeIds.has(id));
  if (scheduled) return live ? Status.LIVE : Status.SCHEDULED;
  return live ? Status.UNSCHEDULED : Status.INACTIVE;
}

// The parent row's status = the highest-priority state among its variants. The Status enum is ordered
// by priority (LIVE=0 … INACTIVE=3), so the minimum wins. INACTIVE when there are no variants.
export function routeStatus(
  variants: Variant[],
  liveShapeIds: Set<string>,
  todayBit: number,
): Status {
  return variants.reduce(
    (best, v) => Math.min(best, variantStatus(v, liveShapeIds, todayBit)),
    Status.INACTIVE,
  );
}
