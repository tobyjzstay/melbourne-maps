import type { ShapePath } from "@/types/shape";
import { ShapeKind } from "@/types/shape";
import { Direction, type Trip } from "@/types/gtfs";
import { shapeFingerprint, variantKeys } from "../lib/variants";
import type { ShapeDetail } from "@/types/shape";
import type { Variant, VariantSchedule } from "./types";

// Shared read-only "no scheduled departures" week (7 empty days) for a pattern with no timetable.
const EMPTY_WEEK: number[][] = [[], [], [], [], [], [], []];

// One schedule per merged pattern, each pairing that pattern's own departures with its own run length.
// Deliberately NOT unioned into a single week: see VariantSchedule.
//
// The week comes off the SHAPE now. It used to be looked up in a whole-network pattern→timetable map
// that shipped with the metadata for all 11,936 shapes; each shape carries its own pattern's week, so
// the variant is built from the shapes it was built from.
function scheduleOf(
  durationByPattern: Map<number, number>,
  weekByPattern: Map<number, number[][]>,
): VariantSchedule[] {
  return [...durationByPattern].map(([pattern, duration]) => ({
    departures: weekByPattern.get(pattern) ?? EMPTY_WEEK,
    duration,
  }));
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
function representativeRank(meta: ShapeDetail | undefined): number {
  if (!meta) return 0;
  if (meta.mergeGroup != null && meta.pattern === meta.mergeGroup) return 2;
  return meta.kind === ShapeKind.Default ? 1 : 0;
}

/** Build a route's variants from its own shapes.
 *
 *  Takes the SHAPES rather than trips: each ShapeDetail already names its representative trip, so the
 *  synthetic Trip the rows and the selection work in is made here instead of by every caller. */
export function buildVariants(
  shapes: ShapeDetail[],
  shapesMap: Map<string, ShapePath>,
  shapeMetaMap: Map<string, ShapeDetail>,
): Variant[] {
  const routeTrips: Trip[] = shapes.map((shape) => ({
    trip_id: shape.tripId,
    route_id: shape.routeId as Trip["route_id"],
    shape_id: shape.id,
    trip_headsign: shape.headsign,
    direction_id: shape.direction as Trip["direction_id"],
    service_id: "",
  }));
  // Group trips by variant key (see variantKeys). Every shape sharing an ordered stop sequence
  // collapses to one variant — this catches the many service-period shape_ids PTV reissues for one
  // pattern — as does an express and the all-stops variant it shares a physical path and headsign with.
  // A genuinely distinct stopping pattern (a short working, a different branch) stays its own variant,
  // so all of them still surface. When a shape has no usable pattern, fall back to geometry fingerprint
  // (loaded shapes) or headsign+direction (unloaded), matching the old behaviour.
  const groups = new Map<
    string,
    {
      days: number;
      // Each merged pattern → the longest representative trip seen for it. PTV reissues one pattern
      // under several shape_ids whose representative trips can differ by a few minutes; the longest is
      // the conservative window, and it stays scoped to the pattern it came from.
      durations: Map<number, number>;
      rank: number;
      shapeIds: string[];
      trip: Trip;
      tripCount: number;
    }
  >();
  const fpCache = new Map<string, string>();
  const keys = variantKeys(shapeMetaMap);
  // pattern → its weekly departures, gathered from the shapes themselves.
  const weekByPattern = new Map<number, number[][]>();
  for (const meta of shapeMetaMap.values())
    if (meta.pattern >= 0 && meta.schedule)
      weekByPattern.set(meta.pattern, meta.schedule);

  for (const trip of routeTrips) {
    if (!trip.shape_id) continue;
    const meta = shapeMetaMap.get(trip.shape_id);
    const grouped = keys.get(trip.shape_id);
    let key: string;
    if (grouped != null) {
      key = grouped;
    } else if (meta?.archived) {
      // An archived shape has no stopping pattern, so it would fall to the geometry FINGERPRINT below —
      // start, middle, end and point count, which is deliberately loose (it exists to catch PTV
      // reissuing one path under many ids). Two archived paths that differ only in the middle would
      // collapse into one row. The payload's geometry index is exact, so use that instead.
      key = `a:${meta.archived.geom}`;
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
        durations: new Map(),
      });
    } else {
      group.shapeIds.push(trip.shape_id);
      group.tripCount++;
      group.days |= days; // union the days every shape of this pattern runs
      // Keep the best representative seen so far. Its trip is what the label, the timeline and the
      // stop list are drawn from, so for a merged variant it has to be the ALL-STOPS member: an
      // express's stop_times would silently drop the stops it runs past.
      const rank = representativeRank(meta);
      if (rank > group.rank) {
        group.trip = trip;
        group.rank = rank;
      }
    }
    if (meta && meta.pattern >= 0) {
      const durations = groups.get(key)!.durations;
      const duration = meta.duration ?? 0;
      durations.set(
        meta.pattern,
        Math.max(durations.get(meta.pattern) ?? 0, duration),
      );
    }
  }

  const variants: Variant[] = [];
  for (const [, { trip, shapeIds, tripCount, days, durations }] of groups) {
    variants.push({
      direction: trip.direction_id ?? Direction.Outbound,
      trip,
      tripCount,
      shapeIds,
      days,
      schedules: scheduleOf(durations, weekByPattern),
      // Trust the date-accurate timetable only when there's a real pattern AND its week came with the
      // shapes; otherwise the status dot falls back to the all-time `days` mask.
      hasSchedule: weekByPattern.size > 0 && durations.size > 0,
      // Stale only when EVERY shape here is archived. A variant collects the shape_ids that share a
      // geometry, and the feed reissues those ids constantly — so one surviving shape means the path is
      // still run and the variant is current, whatever the archive also holds for it.
      archived: shapeIds.every(
        (shapeId) => shapeMetaMap.get(shapeId)?.archived != null,
      ),
    });
  }

  const compareVariants = makeVariantComparator(shapeMetaMap);
  variants.sort((a, b) => a.direction - b.direction || compareVariants(a, b));
  return variants;
}

export function makeVariantComparator(shapeMetaMap?: Map<string, ShapeDetail>) {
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
