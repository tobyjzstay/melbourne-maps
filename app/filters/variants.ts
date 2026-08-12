import { Direction, Shape, Trip } from "@/types/gtfs";
import { shapeFingerprint } from "../lib/variants";
import { ShapeMeta } from "../util";
import { Variant } from "./types";

export function buildVariants(
  routeTrips: Trip[],
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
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
    }
  >();
  const fpCache = new Map<string, string>();

  for (const trip of routeTrips) {
    if (!trip.shape_id) continue;
    const meta = shapeMetaMap.get(trip.shape_id);
    let key: string;
    if (meta && meta.mergeGroup != null) {
      // Variants sharing a full physical path + headsign (express/all-stops, reissued shapes) merge
      // into one entry — the group id already spans every pattern involved. See build-skips.
      key = `mg:${meta.mergeGroup}`;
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
      });
    } else {
      group.shapeIds.push(trip.shape_id);
      group.tripCount++;
      group.days |= days; // union the days every shape of this pattern runs
      // Prefer the main shape as the group's representative: its geometry is loaded,
      // so the label can show endpoints and selecting needs no fetch.
      if (isMain && !group.hasMain) {
        group.trip = trip;
        group.hasMain = true;
      }
    }
  }

  const variants: Variant[] = [];
  for (const [, { trip, shapeIds, tripCount, days }] of groups) {
    variants.push({
      direction: trip.direction_id ?? Direction.Outbound,
      trip,
      tripCount,
      shapeIds,
      days,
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
