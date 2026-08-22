import { Direction, Shape, Trip } from "@/types/gtfs";
import { shapeFingerprint } from "../lib/variants";
import { PatternSchedule, ShapeMeta } from "../util";
import { Variant } from "./types";

// Shared read-only "no scheduled departures" week (7 empty days) for variants with no timetable.
const EMPTY_WEEK: number[][] = [[], [], [], [], [], [], []];

// Union the weekly departure minutes of a variant's pattern(s) into 7 deduped, sorted arrays. Most
// variants are a single pattern, so their arrays are returned as-is (no copy); merged variants combine.
function unionDepartures(
  patterns: Set<number>,
  schedule: PatternSchedule | null,
): number[][] {
  if (!schedule || patterns.size === 0) return EMPTY_WEEK;
  if (patterns.size === 1) return schedule.get([...patterns][0]) ?? EMPTY_WEEK;
  const days = Array.from({ length: 7 }, () => new Set<number>());
  for (const pattern of patterns) {
    const byDay = schedule.get(pattern);
    if (!byDay) continue;
    for (let d = 0; d < 7; d++) for (const min of byDay[d]) days[d].add(min);
  }
  return days.map((s) => [...s].sort((a, b) => a - b));
}

export function buildVariants(
  routeTrips: Trip[],
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
  patternSchedule: PatternSchedule | null,
): Variant[] {
  // Group trips by stop-pattern id (from ingest). Every shape sharing an ordered
  // stop sequence collapses to one variant — this catches the many service-period
  // shape_ids PTV reissues for one pattern — while each genuinely distinct stopping
  // pattern (express, short-working, …) stays a separate variant, so all of them
  // surface. When a pattern id is missing (-1), fall back to geometry fingerprint
  // (loaded shapes) or headsign+direction (unloaded), matching the old behaviour.
  const groups = new Map<
    string,
    {
      trip: Trip;
      shapeIds: string[];
      tripCount: number;
      hasMain: boolean;
      days: number;
      patterns: Set<number>;
      duration: number;
    }
  >();
  const fpCache = new Map<string, string>();

  for (const trip of routeTrips) {
    if (!trip.shape_id) continue;
    const meta = shapeMetaMap.get(trip.shape_id);
    let key: string;
    if (meta && meta.parentGroup != null) {
      // Patterns sharing the same route+direction+PARENT-station sequence merge into one entry — this
      // collapses trains' platform-only variants; trams/buses (no parent stations) stay per-pattern.
      key = `pg:${meta.parentGroup}`;
    } else if (meta && meta.pattern >= 0) {
      key = `p:${meta.pattern}`;
    } else {
      const coords = shapesMap.get(trip.shape_id);
      if (coords) {
        let fp = fpCache.get(trip.shape_id);
        if (fp === undefined)
          fpCache.set(trip.shape_id, (fp = shapeFingerprint(coords)));
        key = `f:${fp}`;
      } else {
        key = `u:${trip.direction_id ?? 0}:${trip.trip_headsign ?? ""}`;
      }
    }
    const isMain = meta?.kind === "main";
    const days = meta?.days ?? 0;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        trip,
        shapeIds: [trip.shape_id],
        tripCount: 1,
        hasMain: isMain,
        days,
        patterns:
          meta && meta.pattern >= 0 ? new Set([meta.pattern]) : new Set(),
        duration: meta?.duration ?? 0,
      });
    } else {
      group.shapeIds.push(trip.shape_id);
      group.tripCount++;
      group.days |= days; // union the days every shape of this pattern runs
      if (meta && meta.pattern >= 0) group.patterns.add(meta.pattern);
      if (meta?.duration)
        group.duration = Math.max(group.duration, meta.duration);
      // Prefer the main shape as the group's representative: its geometry is loaded,
      // so the label can show endpoints and selecting needs no fetch.
      if (isMain && !group.hasMain) {
        group.trip = trip;
        group.hasMain = true;
      }
    }
  }

  const variants: Variant[] = [];
  for (const [
    ,
    { trip, shapeIds, tripCount, days, patterns, duration },
  ] of groups) {
    variants.push({
      direction: trip.direction_id ?? Direction.Outbound,
      trip,
      tripCount,
      shapeIds,
      days,
      departures: unionDepartures(patterns, patternSchedule),
      // Trust the date-accurate timetable only when there's a real pattern AND the schedule is loaded;
      // otherwise the status dot falls back to the all-time `days` mask.
      hasSchedule: patternSchedule != null && patterns.size > 0,
      duration,
    });
  }

  const compareVariants = makeVariantComparator(shapeMetaMap);
  variants.sort((a, b) => a.direction - b.direction || compareVariants(a, b));
  return variants;
}

export function makeVariantComparator(shapeMetaMap?: Map<string, ShapeMeta>) {
  return (a: Variant, b: Variant) => {
    const { trip_headsign: aHeadsign = "" } = a.trip;
    const { trip_headsign: bHeadsign = "" } = b.trip;
    const aTrips =
      shapeMetaMap?.get(a.trip.shape_id ?? "")?.trips ?? a.tripCount;
    const bTrips =
      shapeMetaMap?.get(b.trip.shape_id ?? "")?.trips ?? b.tripCount;
    return (
      aHeadsign.localeCompare(bHeadsign, undefined, { numeric: true }) ||
      bTrips - aTrips
    );
  };
}
