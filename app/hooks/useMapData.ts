import type { Route } from "@/types/route";
import type { ShapeDetail, ShapePath } from "@/types/shape";
import { Stop } from "@/types/stop";
import React from "react";
import {
  getRouteMap,
  getRouteShapes,
  getShapeDetails,
  getShapes,
  getStopMap,
  ShapeRender,
} from "../util";

// The base GTFS data the map renders from: routes, shape geometry and metadata, the trip→shape index and
// stops. `tripShapeMap` is also grown with live trip→shape mappings, so its setter is returned.
export function useMapData() {
  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(
    null,
  );
  const [shapesMap, setShapesMap] = React.useState<Map<
    string,
    ShapePath
  > | null>(null);
  // The four fields a line needs to be drawn, arriving with the geometry. Apart from shapeMetaMap because
  // it is a separate fetch and the only one on the critical path, so the map draws without waiting on the
  // other.
  const [renderMeta, setRenderMeta] = React.useState<Map<
    string,
    ShapeRender
  > | null>(null);
  // Filled in as asked for (by selection, or by expanding a filter row) and accumulated; nothing is
  // needed at first paint.
  const [shapeDetails, setShapeDetails] = React.useState<
    Map<string, ShapeDetail>
  >(new Map());
  const [tripShapeMap, setTripShapeMap] = React.useState<Map<
    string,
    string
  > | null>(null);
  // GTFS stops, with TramTracker names applied and future-rail stations included. Each feed's stops merge
  // into this one map as they arrive.
  const [stopMap, setStopMap] = React.useState<Map<string, Stop> | null>(null);

  // Future-rail lines (SRL/MAR) are ingested as a synthetic GTFS feed, so they arrive as ordinary routes.
  //
  // Retries until the routes land: without them the filter lists every mode empty and disabled, and a
  // single dropped request used to leave it that way for good. A failure stays null rather than an empty
  // Map, which would be indistinguishable from a network with no routes.
  React.useEffect(() => {
    let cancelled = false;
    let attempt = 0;
    const load = async () => {
      // Routes only. Geometry comes from ensureFeeds, for the modes this user has switched on, which the
      // map knows from storage before the routes arrive (see loadActiveFeeds). Fetching
      // DEFAULT_SHOWN_FEEDS here cost anyone with non-default filters 1.8 MB of geometry for modes they
      // had switched off.
      const routes = await getRouteMap();
      if (cancelled) return;
      if (routes) {
        setRouteMap(routes);
        return;
      }
      // A 30s ceiling rather than giving up: usually a phone that has lost the network, and it will come
      // back.
      const wait = Math.min(30_000, 1000 * 2 ** attempt++);
      setTimeout(() => {
        if (!cancelled) void load();
      }, wait);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const loaded = React.useRef(new Set<string>());
  // Apart from `loaded`, so a failed stops fetch and a failed geometry fetch each retry on their own.
  const stopsLoaded = React.useRef(new Set<string>());
  /** Load these feeds' geometry and stops, fetching whatever is missing. Called with the modes switched
   *  on (see activeFeeds in maps.tsx), so a mode draws once ticked and never downloads otherwise. */
  const ensureFeeds = React.useCallback(async (feeds: Iterable<string>) => {
    const wanted = [...feeds];
    // Claimed before the await so a call arriving mid-flight doesn't ask again. Merged rather than
    // replaced, so switching a mode off and on again is free. Not deferred to idle: the default three
    // modes are 2,233 stops, 0.06 MB on the wire.
    const missingStops = wanted.filter(
      (feed) => !stopsLoaded.current.has(feed),
    );
    if (missingStops.length) {
      for (const feed of missingStops) stopsLoaded.current.add(feed);
      void getStopMap(missingStops).then((stops) => {
        if (!stops) {
          for (const feed of missingStops) stopsLoaded.current.delete(feed);
          return;
        }
        setStopMap((previous) => {
          const merged = new Map(previous ?? []);
          for (const [id, stop] of stops) merged.set(id, stop);
          return merged;
        });
      });
    }

    const missing = wanted.filter((feed) => !loaded.current.has(feed));
    if (missing.length === 0) return;
    for (const feed of missing) loaded.current.add(feed);
    const extra = await getShapes(missing);
    if (!extra) {
      // Let a later toggle retry rather than leaving those routes undrawable for the session.
      for (const feed of missing) loaded.current.delete(feed);
      return;
    }
    setShapesMap((previous) => {
      const merged = new Map(previous);
      for (const [shapeId, shape] of extra.shapesMap)
        merged.set(shapeId, shape);
      return merged;
    });
    // The render fields come with the geometry, so a mode ticked on before the metadata lands still
    // draws.
    setRenderMeta((previous) => {
      const merged = new Map(previous);
      for (const [shapeId, meta] of extra.renderMeta) merged.set(shapeId, meta);
      return merged;
    });
  }, []);

  // The store is the ref, not the state: a caller awaiting a load must read the answer at once, and the
  // state mirror only reaches ref consumers in an effect that hasn't run when the await resolves. Reading
  // that gap made the first click on any route line silently do nothing.
  const detailStore = React.useRef(new Map<string, ShapeDetail>());
  const detailInFlight = React.useRef(new Map<string, Promise<void>>());
  const routesAsked = React.useRef(new Set<string>());
  const publish = React.useCallback((details: ShapeDetail[]) => {
    if (details.length === 0) return;
    for (const detail of details) detailStore.current.set(detail.id, detail);
    setShapeDetails(new Map(detailStore.current));
  }, []);

  /** Detail for exactly these shapes, if not held already. Returns the records, so a caller can act on
   *  them without waiting for a render. */
  const ensureShapeDetails = React.useCallback(
    async (shapeIds: Iterable<string>): Promise<ShapeDetail[]> => {
      const ids = [...shapeIds].filter(Boolean);
      const waits = ids
        .map((shapeId) => detailInFlight.current.get(shapeId))
        .filter((pending): pending is Promise<void> => !!pending);
      const missing = ids.filter(
        (shapeId) =>
          !detailStore.current.has(shapeId) &&
          !detailInFlight.current.has(shapeId),
      );
      if (missing.length > 0) {
        const run = (async () => {
          const details = await getShapeDetails(missing);
          publish(details);
        })().finally(() => {
          for (const shapeId of missing) detailInFlight.current.delete(shapeId);
        });
        // Claimed before awaiting, so a second caller joins this load rather than opening its own.
        for (const shapeId of missing) detailInFlight.current.set(shapeId, run);
        waits.push(run);
      }
      await Promise.all(waits);
      return ids
        .map((shapeId) => detailStore.current.get(shapeId))
        .filter((detail): detail is ShapeDetail => !!detail);
    },
    [publish],
  );

  /** What a filter row needs when it is expanded, and anything asking for a route's representative. */
  const ensureRouteShapes = React.useCallback(
    async (routeIds: Iterable<string>) => {
      const missing = [...routeIds].filter(
        (routeId) => routeId && !routesAsked.current.has(routeId),
      );
      if (missing.length === 0) return;
      for (const routeId of missing) routesAsked.current.add(routeId);
      publish(await getRouteShapes(missing));
    },
    [publish],
  );

  return {
    routeMap,
    shapeDetails,
    ensureShapeDetails,
    ensureRouteShapes,
    shapesMap,
    renderMeta,
    tripShapeMap,
    setTripShapeMap,
    stopMap,
    ensureFeeds,
  };
}
