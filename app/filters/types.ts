import { Direction, Route, Shape, Trip } from "@/types/gtfs";

export type Variant = {
  direction: Direction;
  trip: Trip;
  tripCount: number; // how many trips run this geometry — the standard route runs the most
  shapeIds: Shape["shape_id"][]; // all shape_ids sharing this geometry (PTV re-issues per service period)
  days: number; // weekday bitmask (bit0=Mon … bit6=Sun) the variant is scheduled to run — fallback for the status dot
  // Weekly timetable: 7 arrays (Mon=0 … Sun=6) of sorted first-stop departure minutes-since-midnight,
  // unioned across the variant's pattern(s). Drives the time-aware status dot. The timetable is
  // date-accurate (this week's active services), so it is legitimately empty for a pattern that isn't
  // running this week — DON'T fall back to `days` in that case (see hasSchedule).
  departures: number[][];
  // True when this variant has a real stop-pattern AND its date-accurate timetable was loaded — the
  // status dot then trusts `departures` (empty ⇒ not running ⇒ INACTIVE, not a false SCHEDULED). False
  // for patternless synthetic shapes, or before the timetable loads — status falls back to the all-time
  // `days` weekday mask. This is the flag that stops out-of-service-period variants lighting the dot.
  hasSchedule: boolean;
  duration: number; // representative trip length (seconds) — the "running now" window for the status dot
};

// Melbourne reissues one real bus route under several dataset partitions, so the
// same service appears as multiple route_ids sharing both route_short_name and
// route_long_name (e.g. "200 Bulleen - City" under route_id prefixes 14/17/33).
// Collapse those into a single row. long_name is part of the key because regional
// towns reuse bare numbers ("5" is a different route in Bendigo, Torquay, Moe, …),
// so keying on the number alone would wrongly merge unrelated services.
export type RouteGroup = {
  key: string;
  route: Route; // representative — every member shares name/colour/type
  memberIds: Route["route_id"][]; // every route_id collapsed into this row
};
