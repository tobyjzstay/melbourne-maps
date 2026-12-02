import type { ShapePath } from "@/types/shape";
import { ShapeKind } from "@/types/shape";
import { Direction, type Trip } from "@/types/gtfs";
import { shapeFingerprint, variantKeys } from "../lib/variants";
import type { ShapeDetail } from "@/types/shape";
import type { Variant, VariantSchedule } from "./types";

const EMPTY_WEEK: number[][] = [[], [], [], [], [], [], []];

// One schedule per merged pattern, deliberately not unioned into a single week: see VariantSchedule.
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
 * Higher is better. The representative's trip is what the variant's label, stop list and timeline come
 * from.
 *
 * The canonical member wins outright: ingest records the all-stops pattern as the merge_group (see
 * scripts/build-skips.ts), and picking anything else would drop the stops an express runs past. Kind
 * Default is no proxy: of 170 merge groups that merge two variants, 64 have no default member and another
 * 44 have one that itself skips. Below that, a default shape (its geometry is already loaded), else the
 * first.
 */
function representativeRank(meta: ShapeDetail | undefined): number {
  if (!meta) return 0;
  if (meta.mergeGroup != null && meta.pattern === meta.mergeGroup) return 2;
  return meta.kind === ShapeKind.Default ? 1 : 0;
}

/** Takes shapes rather than trips: each ShapeDetail names its representative trip, so the synthetic Trip
 *  the rows and the selection work in is made here instead of by every caller. */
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
  // Shapes sharing a variant key (see variantKeys) collapse to one variant: PTV's per-service-period
  // reissues of a pattern, and an express with the all-stops variant it shares a path and headsign with.
  // With no usable pattern, fall back to the geometry fingerprint (loaded shapes) or headsign+direction
  // (unloaded).
  const groups = new Map<
    string,
    {
      days: number;
      // Pattern → its longest representative trip. PTV's reissues of one pattern can differ by a few
      // minutes; the longest is the conservative window.
      durations: Map<number, number>;
      rank: number;
      shapeIds: string[];
      trip: Trip;
      tripCount: number;
    }
  >();
  const fpCache = new Map<string, string>();
  const keys = variantKeys(shapeMetaMap);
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
      // The fingerprint below is deliberately loose (start, middle, end, point count) and would collapse
      // two archived paths differing only in the middle. The archived geometry index is exact.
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
      group.days |= days;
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
      hasSchedule: weekByPattern.size > 0 && durations.size > 0,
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
