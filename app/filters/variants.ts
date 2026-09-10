import { Direction, Shape, Trip } from "@/types/gtfs";
import { shapeFingerprint, variantKeys } from "../lib/variants";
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

/**
 * How good a shape is as its variant's representative, higher being better. The representative's trip
 * is what the variant's label, stop list and timeline all come from.
 *
 * The canonical member wins outright. When ingest merges an express onto an all-stops variant it records
 * the ALL-STOPS pattern as the group's merge_group (see scripts/build-skips.ts: "its stop_times cover
 * every stop in the merged variant, so the timeline shows them all, not an express's skips"), so a shape
 * whose own pattern IS the merge group is that member — and picking anything else would quietly drop the
 * stops the express runs past. `kind === "main"` is not a good enough proxy: of the 170 merge groups that
 * actually merge two variants, 64 have no main member at all and another 44 have one that itself skips.
 *
 * Below that, prefer a main shape — its geometry is already loaded, so the label can show endpoints and
 * selecting needs no fetch — and otherwise take whatever came first.
 */
function representativeRank(meta: ShapeMeta | undefined): number {
  if (!meta) return 0;
  if (meta.mergeGroup != null && meta.pattern === meta.mergeGroup) return 2;
  return meta.kind === "main" ? 1 : 0;
}

export function buildVariants(
  routeTrips: Trip[],
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
  patternSchedule: PatternSchedule | null,
): Variant[] {
  // Group trips by variant key (see variantKeys). Every shape sharing an ordered stop sequence
  // collapses to one variant — this catches the many service-period shape_ids PTV reissues for one
  // pattern — as does an express and the all-stops variant it shares a physical path and headsign with.
  // A genuinely distinct stopping pattern (a short working, a different branch) stays its own variant,
  // so all of them still surface. When a shape has no usable pattern, fall back to geometry fingerprint
  // (loaded shapes) or headsign+direction (unloaded), matching the old behaviour.
  const groups = new Map<
    string,
    {
      trip: Trip;
      shapeIds: string[];
      tripCount: number;
      rank: number;
      days: number;
      patterns: Set<number>;
      duration: number;
    }
  >();
  const fpCache = new Map<string, string>();
  const keys = variantKeys(shapeMetaMap);

  for (const trip of routeTrips) {
    if (!trip.shape_id) continue;
    const meta = shapeMetaMap.get(trip.shape_id);
    const grouped = keys.get(trip.shape_id);
    let key: string;
    if (grouped != null) {
      key = grouped;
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
    const days = meta?.days ?? 0;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        trip,
        shapeIds: [trip.shape_id],
        tripCount: 1,
        rank: representativeRank(meta),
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
      // Keep the best representative seen so far. Its trip is what the label, the timeline and the
      // stop list are drawn from, so for a merged variant it has to be the ALL-STOPS member: an
      // express's stop_times would silently drop the stops it runs past.
      const rank = representativeRank(meta);
      if (rank > group.rank) {
        group.trip = trip;
        group.rank = rank;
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
