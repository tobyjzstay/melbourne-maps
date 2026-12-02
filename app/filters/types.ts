import type { Route } from "@/types/route";
import { Direction, Shape, Trip } from "@/types/gtfs";

// One merged stop-pattern's share of a variant's timetable. Merged patterns don't take the same time to run
// (Warrnambool merges a 192-minute evening service with a 215-minute one), so each keeps its own departures
// and run length; measuring a union against the longest member lit SCHEDULED for a service already arrived.
export type VariantSchedule = {
  // 7 arrays (Mon=0 … Sun=6) of sorted first-stop departure minutes-since-midnight. Date-accurate (this week's
  // services), so legitimately empty for a pattern not running this week: don't fall back to `days` then.
  departures: number[][];
  // Seconds: this pattern's representative trip length, the window its departures are running for.
  duration: number;
};

export type Variant = {
  days: number; // weekday bitmask (bit0=Mon … bit6=Sun); the status dot's fallback
  direction: Direction;
  // A real stop pattern whose date-accurate timetable has loaded, so the status dot trusts `schedules` (empty ⇒
  // INACTIVE, not a false SCHEDULED). Otherwise it falls back to the all-time `days` mask. This is what stops
  // out-of-service-period variants lighting the dot.
  hasSchedule: boolean;
  schedules: VariantSchedule[]; // one per merged pattern
  shapeIds: Shape["shape_id"][]; // all shape_ids sharing this geometry (PTV re-issues per service period)
  trip: Trip;
  tripCount: number; // the standard route runs the most
};

// Melbourne reissues one bus route under several dataset partitions, so one service appears as several
// route_ids sharing short and long name (e.g. "200 Bulleen - City" under prefixes 14/17/33). long_name is in
// the key because regional towns reuse bare numbers ("5" in Bendigo, Torquay, Moe, …).
export type RouteGroup = {
  key: string;
  memberIds: Route["id"][];
  route: Route; // every member shares name/colour/type
};
