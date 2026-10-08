import type { Route, RouteSchedule } from "@/types/route";
import type { ShapeDetail, ShapePath } from "@/types/shape";
import { Stop } from "@/types/stop";
import React from "react";
import {
  getRouteMap,
  getRouteSchedules,
  getRouteShapes,
  getShapeDetails,
  getShapes,
  getStopMap,
  ShapeRender,
} from "../util";

// Loads the base GTFS data the map renders from: routes, main-shape geometry + metadata, the
// trip→shape index, and the stop map (with TramTracker names applied). Two independent effects so the
// heavier stops payload doesn't block the initial route render. `tripShapeMap` is also grown by the
// vehicle poller with live trip→shape mappings, so its setter is returned.
export function useMapData() {
  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(
    null,
  );
  const [shapesMap, setShapesMap] = React.useState<Map<
    string,
    ShapePath
  > | null>(null);
  // The four fields a line needs to be DRAWN, for the shapes whose geometry is loaded — it arrives with
  // that geometry and grows with it. Held apart from shapeMetaMap because the two are now two fetches:
  // this one is on the critical path and this one alone, so the map draws without waiting on the other.
  const [renderMeta, setRenderMeta] = React.useState<Map<
    string,
    ShapeRender
  > | null>(null);
  // Shape detail, filled in as it is asked for — by selection, or by expanding a filter row. The
  // lazy half of the Shape/ShapeDetail split: nothing is here at first paint and nothing needs to be.
  // Accumulates, like the geometry does: a shape looked at once stays looked up.
  const [shapeDetails, setShapeDetails] = React.useState<
    Map<string, ShapeDetail>
  >(new Map());
  const [tripShapeMap, setTripShapeMap] = React.useState<Map<
    string,
    string
  > | null>(null);
  // The one stop map: GTFS stops, with TramTracker names applied and synthetic future-rail stations
  // folded in. Held once (no separate raw gtfs map + merged copy) — the async inputs are merged
  // forward into this single map as each arrives.
  const [stopMap, setStopMap] = React.useState<Map<string, Stop> | null>(null);
  // When each route runs, per route_id — what the filter list's status dots are drawn from before a
  // route's shapes have been fetched. Static for the day and 15.8 KB, so it is asked for once and is
  // never on anything's critical path: until it lands the dots are simply absent, which is what they
  // were before it existed.
  const [routeSchedules, setRouteSchedules] = React.useState<Record<
    string,
    RouteSchedule
  > | null>(null);
  // The stops TramTracker serves that have no GTFS stop at all — kept beside the stop map rather than in
  // it, since everything that keys off a stop_id (drawing, trips, the archive diff) has nothing to key on
  // for these. Search indexes them; selecting one draws it from TramTracker's own coordinate.

  // Load GTFS data. Stops are deferred to a separate non-blocking effect so the heavier 960 KB payload
  // doesn't delay the initial render. Future-rail lines (SRL/MAR) are ingested as a synthetic GTFS
  // feed, so they arrive here as normal routes/shapes/stops — no separate fetch or merge.
  //
  // Keeps trying until both halves are in. Neither is optional: without routes the filter lists every
  // mode with 0 routes and its checkboxes disabled, and without shapes the map draws nothing but the
  // base style — which is what a single dropped request used to leave behind permanently, since nothing
  // ever asked again. `setRouteMap(routes ?? new Map())` was part of that: an empty map is indistinguish-
  // able from a network with no routes in it, so the failure was invisible as well as unrecoverable.
  React.useEffect(() => {
    let cancelled = false;
    let attempt = 0;
    const load = async () => {
      // Routes only. The GEOMETRY is asked for by ensureFeeds, with the modes this user actually has
      // switched on — which the map knows from storage before the routes arrive (see loadActiveFeeds).
      //
      // It used to fetch DEFAULT_SHOWN_FEEDS here unconditionally and then let ensureFeeds ask again for
      // the real selection: two requests, and for anyone whose filters are not the defaults the first
      // one was 1.8 MB of geometry for modes they had switched off. The defaults are a default SETTING,
      // not a set of modes to always download.
      const routes = await getRouteMap();
      if (cancelled) return;
      if (routes) {
        setRouteMap(routes);
        return;
      }
      // Backs off to a 30s ceiling and stays there rather than giving up: the usual reason to be here is
      // a phone that has lost the network, and it will come back.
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

  // Its own effect, like the stops: nothing waits on it.
  React.useEffect(() => {
    let cancelled = false;
    void getRouteSchedules().then((schedules) => {
      if (!cancelled && schedules) setRouteSchedules(schedules);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Make sure these feeds' geometry is loaded, fetching whatever is missing.
   *
   * Called with the set of modes currently switched on (see activeFeeds in maps.tsx), so a mode's routes
   * are drawn the moment it is ticked and never downloaded if it is not.
   */
  const loaded = React.useRef(new Set<string>());
  // Tracked separately from the geometry, because the two are seeded differently: the initial load
  // fetches the default feeds' shapes itself and marks them loaded above, so a shapes-keyed check would
  // skip the very modes a first visit shows — and their stops would never be fetched at all.
  const stopsLoaded = React.useRef(new Set<string>());
  const ensureFeeds = React.useCallback(async (feeds: Iterable<string>) => {
    const wanted = [...feeds];
    // Stops for any mode that hasn't got them yet, including the defaults. Claimed before the await so a
    // second call arriving while this one is in flight doesn't ask again. They merge into whatever is
    // already loaded rather than replacing it, so switching a mode off keeps its stops and switching it
    // back on is free.
    //
    // Not deferred to idle the way the whole-table fetch was: the default three modes are 2,233 stops,
    // 0.06 MB on the wire, which is not worth holding back — it was 28,884 stops and 0.87 MB when that
    // deferral was written.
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
    // draws — the same guarantee the first paint gets.
    setRenderMeta((previous) => {
      const merged = new Map(previous);
      for (const [shapeId, meta] of extra.renderMeta) merged.set(shapeId, meta);
      return merged;
    });
  }, []);

  // THE STORE IS THE REF, not the state. `shapeDetails` below mirrors it so React re-renders, but a
  // caller that awaits a load has to be able to read the answer immediately — and state does not work
  // that way: the ref consumers sync from it in an effect, which has not run when the await resolves.
  // Clicking a route line read exactly that gap and found nothing, so the first click on any line
  // silently did nothing and the second one worked.
  const detailStore = React.useRef(new Map<string, ShapeDetail>());
  const detailInFlight = React.useRef(new Map<string, Promise<void>>());
  const routesAsked = React.useRef(new Set<string>());
  const publish = React.useCallback((details: ShapeDetail[]) => {
    if (details.length === 0) return;
    for (const detail of details) detailStore.current.set(detail.id, detail);
    setShapeDetails(new Map(detailStore.current));
  }, []);

  /** Detail for these shapes, if it isn't held already — exactly those, nothing around them.
   *
   *  RETURNS the records asked for, so a caller can act on them without waiting for a render. */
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

  /** Every shape of these routes — what a filter row needs when it is expanded, and what anything
   *  asking for a route's representative needs. */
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
    routeSchedules,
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
