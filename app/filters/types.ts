import type { Route } from "@/types/route";
import { Direction, Shape, Trip } from "@/types/gtfs";

// One merged stop-pattern's share of a variant's timetable. A variant can merge several patterns (an
// express onto the all-stops variant it shares a path with, a short working onto the full run), and they
// do NOT take the same time to run: the Warrnambool line merges a 192-minute evening service with a
// 215-minute one. So each pattern keeps its own departures WITH its own run length, rather than the
// departures being unioned and measured against the longest member — that lit the SCHEDULED dot for a
// service that had already arrived.
export type VariantSchedule = {
  // Weekly timetable: 7 arrays (Mon=0 … Sun=6) of sorted first-stop departure minutes-since-midnight.
  // Date-accurate (this week's active services), so it is legitimately empty for a pattern that isn't
  // running this week — DON'T fall back to `days` in that case (see hasSchedule).
  departures: number[][];
  // This pattern's representative trip length (seconds) — the window ITS departures are running for.
  duration: number;
};

export type Variant = {
  // Every shape of this variant comes from an archived feed — nothing in the current one runs it. A
  // variant groups several shape_ids, so ONE surviving shape keeps the whole variant current: the route
  // still runs this path, the feed has merely reissued the id.
  archived: boolean;
  days: number; // weekday bitmask (bit0=Mon … bit6=Sun) the variant is scheduled to run — fallback for the status dot
  direction: Direction;
  // True when this variant has a real stop-pattern AND its date-accurate timetable was loaded — the
  // status dot then trusts `schedules` (empty ⇒ not running ⇒ INACTIVE, not a false SCHEDULED). False
  // for patternless synthetic shapes, or before the timetable loads — status falls back to the all-time
  // `days` weekday mask. This is the flag that stops out-of-service-period variants lighting the dot.
  hasSchedule: boolean;
  schedules: VariantSchedule[]; // one per merged pattern — drives the time-aware status dot
  shapeIds: Shape["shape_id"][]; // all shape_ids sharing this geometry (PTV re-issues per service period)
  trip: Trip;
  tripCount: number; // how many trips run this geometry — the standard route runs the most
};

// Melbourne reissues one real bus route under several dataset partitions, so the
// same service appears as multiple route_ids sharing both route_short_name and
// route_long_name (e.g. "200 Bulleen - City" under route_id prefixes 14/17/33).
// Collapse those into a single row. long_name is part of the key because regional
// towns reuse bare numbers ("5" is a different route in Bendigo, Torquay, Moe, …),
// so keying on the number alone would wrongly merge unrelated services.
export type RouteGroup = {
  key: string;
  memberIds: Route["id"][]; // every route_id collapsed into this row
  route: Route; // representative — every member shares name/colour/type
};
