import type { ShapeDetail, ShapePath } from "@/types/shape";
import React from "react";
import type { VariantKind } from "../lib/variants";
import { tryFetch } from "../util";
import type { Route } from "@/types/route";
import type { Stop } from "@/types/stop";

// Route variants a PREVIOUS weekly GTFS feed had that the current one has dropped.
//
// The feed is republished weekly and PTV renames every shape_id when it does, so a route that changed
// path — or was withdrawn — leaves nothing behind in the live data to look at. The layered store keeps
// every feed we have (see scripts/build-gtfs-layers.ts and app/api/gtfs-layers.ts), and this is how the
// map reads the parts of it the current feed no longer draws.
//
// WHAT AN ARCHIVED VARIANT HAS, AND HASN'T. The store holds the journey behind every trip of every kept
// feed, so an archived variant lists its stops and lays out a timeline exactly as a live one does — the
// endpoint it asks falls back to the layered store when the live feed has never heard of the trip.
// What it has no claim to is the PRESENT: no status dot and no upcoming services, because nothing is
// running it. That falls out of the metadata below being deliberately empty rather than guessed at —
// `pattern: -1` (the payload's own word for "no pattern supplied") and `days: 0`.
//
// Behind the "Archived variants" toggle, off by default: it answers "what did this used to be?", which
// is not the question someone opening the map is usually asking. Every kept feed is merged at once,
// server-side, down to just the shapes the current feed has dropped — there is no week to choose.

type ArchivePayload = {
  geometries: number[][];
  metadata: Record<
    string,
    {
      direction: number;
      feed: string;
      geom: number;
      headsign: string;
      isMain: boolean;
      kind: VariantKind;
      mainLine: boolean;
      mergeWith?: string;
      route_id: string;
      trip_id: string;
      trips: number;
    }
  >;
  routes: Route[];
  shapeIndex: Record<string, number>;
  stops: Stop[];
};

export type ShapeArchive = {
  /** The archive's own shape records — the withdrawn variants nothing else can describe. */
  detailMap: Map<string, ShapeDetail>;
  /** Routes the snapshot ran, including ones the live feed has since dropped. */
  routeMap: Map<string, Route>;
  shapesMap: Map<string, ShapePath>;
  /** Stops the live feed has dropped — an archived timeline calls at these and can name them only from
   *  here. Without them it prints a raw id, as the Showgrounds Station run did. */
  stopMap: Map<string, Stop>;
};

/**
 * The dropped shapes, fetched per mode and ACCUMULATED. Mounted once, at the top of the map.
 *
 * Deferred behind the live payload by nature rather than by scheduling: it is a second request, and the
 * map draws whatever it has. Fetched per mode for the same reason the live payload is — geometry for a
 * mode behind an unticked box is bytes nobody will look at, and the bus archive alone is 5 MB.
 *
 * TWO REQUESTS, because the list and the map want different things.
 *
 *  · the INDEX, once, covering every mode: what each archived variant is — its route, headsign,
 *    direction and grouping key — and the routes and stops needed to name it. 60 KB gzipped for the
 *    whole network's history, because it carries no geometry.
 *  · the GEOMETRY, per mode, accumulated: the paths, which are 21.5 MB of the archive's 22 MB and are
 *    only wanted for modes the map is actually drawing.
 *
 * That split is what lets the filter list show every archived variant there is, including for a mode
 * whose box has never been ticked. A variant with no geometry loaded still has a row, a headsign and a
 * stop timeline; what it has not got is a line on the map, which is the one thing an unticked mode was
 * never going to show anyway.
 *
 * The geometry half ACCUMULATES, because that is what the live data does. `ensureFeeds` loads a mode's
 * geometry when it is first needed and never unloads it, so unticking Tram leaves every tram route and
 * variant in the filter list — it only stops them being DRAWN. This used to re-request the narrowed set
 * and throw away what it already had, so unticking Tram took 93 archived rows out of the list while the
 * 160 live ones stayed: the same list, two different rules.
 */
export function useShapeArchive(
  feeds: Iterable<string>,
  enabled: boolean,
  /** The selected shape, so an archived variant of an unticked mode can still be drawn — see below. */
  selectedShapeId?: string | null,
): ShapeArchive | null {
  // The all-modes index: what every archived variant IS. Fetched once.
  const [index, setIndex] = React.useState<{
    detailMap: Map<string, ShapeDetail>;
    /** shape_id → the mode whose geometry request carries it. */
    feedOf: Map<string, string>;
    routeMap: Map<string, Route>;
    stopMap: Map<string, Stop>;
  } | null>(null);
  // The geometry, per mode, kept across toggles and across changes to which modes are on.
  const [paths, setPaths] = React.useState<{
    feeds: Set<string>;
    shapesMap: Map<string, ShapePath>;
  }>({ feeds: new Set(), shapesMap: new Map() });

  const indexInFlight = React.useRef(false);
  React.useEffect(() => {
    if (!enabled || index || indexInFlight.current) return;
    indexInFlight.current = true;
    let live = true;
    void tryFetch("/api/history/shapes?index=1")
      .then((response) => (response?.ok ? response.json() : null))
      .then((body: ArchivePayload | null) => {
        if (!live) return;
        const metaMap = new Map<string, ShapeDetail>();
        const feedOf = new Map<string, string>();
        for (const [shapeId, meta] of Object.entries(body?.metadata ?? {})) {
          metaMap.set(shapeId, metaOf(shapeId, meta));
          if (meta.feed) feedOf.set(shapeId, meta.feed);
        }
        const routeMap = new Map<string, Route>();
        for (const route of body?.routes ?? [])
          routeMap.set(route.id, route);
        const stopMap = new Map<string, Stop>();
        for (const stop of body?.stops ?? []) stopMap.set(stop.id, stop);
        setIndex({ detailMap: metaMap, feedOf, routeMap, stopMap });
      })
      .finally(() => {
        indexInFlight.current = false;
      });
    return () => {
      live = false;
    };
  }, [enabled, index]);

  /**
   * The mode of a SELECTED archived variant whose paths are not held, or null.
   *
   * Every archived variant has a row and a stop timeline the moment the index lands, because neither
   * needs geometry. Selecting one did nothing on the map, though, if its mode had never been ticked —
   * the highlight had no path to draw. So a selection pulls its own mode's geometry in, which is the
   * same on-demand loading useSelection already does for live shapes it has no geometry for.
   *
   * Read off the index rather than the route map: a variant whose route the current feed still runs is
   * served under the CURRENT route_id, whose Route object the archive deliberately does not ship, so
   * there would be nothing to look a feed up on.
   */
  const wantedForSelection =
    enabled && selectedShapeId && index && !paths.shapesMap.has(selectedShapeId)
      ? (index.feedOf.get(selectedShapeId) ?? null)
      : null;

  // Only the modes whose paths are not held yet. Sorted so the request is stable whatever order the
  // caller's set iterates.
  const missing = enabled
    ? [
        ...new Set([
          ...feeds,
          ...(wantedForSelection ? [wantedForSelection] : []),
        ]),
      ]
        .filter((feed) => !paths.feeds.has(feed))
        .sort()
    : [];
  const request = missing.length > 0 ? missing.join(",") : null;
  const pathsInFlight = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!request || pathsInFlight.current === request) return;
    pathsInFlight.current = request;
    let live = true;
    const query = `/api/history/shapes?feeds=${encodeURIComponent(request)}`;
    void tryFetch(query)
      .then((response) => (response?.ok ? response.json() : null))
      .then((body: ArchivePayload | null) => {
        if (!live) return;
        const asked = new Set(request.split(","));
        setPaths((prev) => {
          // Marked asked even on a failure or an empty answer: retrying it every render would hammer
          // the endpoint, and a mode with no archived geometry is a perfectly good answer.
          const shapesMap = new Map(prev.shapesMap);
          if (body)
            // The wire arrays, kept as they arrive — same as the live decoder (see ShapePath). Shapes
            // sharing a geometry share the instance, which is what the dedup downstream keys on.
            for (const [shapeId, at] of Object.entries(body.shapeIndex)) {
              const geometry = body.geometries[at];
              if (geometry) shapesMap.set(shapeId, geometry);
            }
          return { feeds: new Set([...prev.feeds, ...asked]), shapesMap };
        });
      })
      .finally(() => {
        if (pathsInFlight.current === request) pathsInFlight.current = null;
      });
    return () => {
      live = false;
    };
  }, [request]);

  return React.useMemo(
    () =>
      enabled && index
        ? {
            detailMap: index.detailMap,
            routeMap: index.routeMap,
            stopMap: index.stopMap,
            shapesMap: paths.shapesMap,
          }
        : null,
    [enabled, index, paths],
  );
}

/** One archived shape's record, in the app's own ShapeDetail shape. */
function metaOf(
  shapeId: string,
  meta: ArchivePayload["metadata"][string],
): ShapeDetail {
  return {
    id: shapeId,
    routeId: meta.route_id,
    tripId: meta.trip_id,
    // The archive's own geometry is held beside this, in shapesMap — an archived record describes the
    // variant, and the path is fetched per mode like the live one.
    path: [],
    direction: meta.direction,
    headsign: meta.headsign,
    isMain: meta.isMain,
    // Both from the server, and deliberately NOT derived from one another: ingest keeps them apart, and
    // a short working promoted to kind "main" is still not its route's is_main winner, so it takes the
    // "a" suffix like any other alternative (see variantSuffix).
    kind: meta.kind,
    trips: meta.trips,
    // Whether the browse map draws this line by default. From the server, which applies the live feed's
    // own rule to archived shapes (see canonicalLineShapes). False does NOT mean invisible: the shape is
    // still a row in the filter list, and still drawn when it is selected.
    mainLine: meta.mainLine,
    // No stopping pattern and no weekday footprint of its own. -1 is the payload's existing word for
    // "the server supplied none", which the variant grouping handles by falling back to the geometry.
    pattern: -1,
    days: 0,
    // The STORE's geometry id, stable across requests — see DroppedShapeMeta.geom.
    archived: { geom: meta.geom },
    ...(meta.mergeWith ? { mergeWith: meta.mergeWith } : {}),
  };
}

/**
 * The live maps with an archived snapshot merged in. LIVE WINS every key it has — the current feed is
 * the truth about anything still running, and the archive only fills in what it no longer carries.
 *
 * That ordering is the same rule the generated RouteId merge applies (see generate-route-ids.ts), and it
 * matters most for the newest snapshot, whose shape_ids are the live ones: without it, selecting it
 * would quietly replace live shapes with copies carrying no pattern or schedule.
 */
/**
 * Archived shapes that merge with a current variant adopt its GROUPING.
 *
 * The filter groups variants by `baseKeyOf` — a parent-station group if there is one, else the stopping
 * pattern — and unions those through merge_group. Archived metas arrive with none of the three: no
 * pattern (there is no live interning to put them in), no parent group, no merge group. So an archived
 * express could never land in the same row as the all-stops run it is a version of; it sat beside it,
 * greyed, looking like a variant the network had dropped. ABY's Albury → Southern Cross express, which
 * skips Benalla and Euroa on the same rails, is the case that showed it.
 *
 * The server names the current shape each archived one belongs with (see mergeTargetOf, which applies
 * build-skips' rule to the layered store). Copying that shape's pattern, parent group and merge group
 * across is what actually joins them: both sides then produce the same key, so `variantKeys` puts them
 * in one row and a selection fans out to both geometries. The row is not greyed, and should not be — the
 * service still runs, and the archived shape is an older drawing of it.
 *
 * Applied to the MERGED map rather than inside the fetch, because the target's grouping lives in the
 * live metadata and the two arrive independently: the archive can land first.
 */
export function adoptMergeTargets(
  merged: Map<string, ShapeDetail> | null,
  live: Map<string, ShapeDetail> | null,
): Map<string, ShapeDetail> | null {
  if (!merged || !live) return merged;
  let out: Map<string, ShapeDetail> | null = null;
  for (const [shapeId, meta] of merged) {
    if (!meta.archived || !meta.mergeWith) continue;
    const target = live.get(meta.mergeWith);
    if (!target) continue;
    out ??= new Map(merged);
    out.set(shapeId, {
      ...meta,
      pattern: target.pattern,
      parentGroup: target.parentGroup,
      mergeGroup: target.mergeGroup,
    });
  }
  return out ?? merged;
}

export function mergeArchive<T>(
  live: Map<string, T> | null,
  archived: Map<string, T> | undefined,
): Map<string, T> | null {
  if (!archived?.size) return live;
  return new Map([...archived, ...(live ?? [])]);
}
