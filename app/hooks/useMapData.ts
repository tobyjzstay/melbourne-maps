import { Route, Shape, Stop } from "@/types/gtfs";
import { UnmappedTramStop } from "@/types/tramtracker";
import React from "react";
import { DEFAULT_SHOWN_FEEDS } from "../filters/groups";
import {
  getFeedGeometry,
  getMainShapes,
  getRouteMap,
  getStopMap,
  getTramStopNames,
  getUnmappedTramStops,
  PatternSchedule,
  ShapeMeta,
} from "../util";

// Loads the base GTFS data the map renders from: routes, main-shape geometry + metadata, the
// trip→shape index, and the stop map (with TramTracker names applied). Two independent effects so the
// heavier stops payload doesn't block the initial route render. `tripShapeMap` is also grown by the
// vehicle poller with live trip→shape mappings, so its setter is returned.
export function useMapData() {
  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(
    null,
  );
  const [shapesMap, setShapesMap] = React.useState<Map<string, Shape[]> | null>(
    null,
  );
  const [shapeMetaMap, setShapeMetaMap] = React.useState<Map<
    string,
    ShapeMeta
  > | null>(null);
  const [tripShapeMap, setTripShapeMap] = React.useState<Map<
    string,
    string
  > | null>(null);
  // pattern id → weekly first-stop departure minutes (see PatternSchedule) — drives the filter status dot.
  const [patternSchedule, setPatternSchedule] =
    React.useState<PatternSchedule | null>(null);
  // The one stop map: GTFS stops, with TramTracker names applied and synthetic future-rail stations
  // folded in. Held once (no separate raw gtfs map + merged copy) — the async inputs are merged
  // forward into this single map as each arrives.
  const [stopMap, setStopMap] = React.useState<Map<string, Stop> | null>(null);
  // The stops TramTracker serves that have no GTFS stop at all — kept beside the stop map rather than in
  // it, since everything that keys off a stop_id (drawing, trips, the archive diff) has nothing to key on
  // for these. Search indexes them; selecting one draws it from TramTracker's own coordinate.
  const [unmappedTramStops, setUnmappedTramStops] = React.useState<
    UnmappedTramStop[]
  >([]);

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
      const [routes, mainShapes] = await Promise.all([
        getRouteMap(),
        // Geometry for the modes a first visit shows, and nothing else: the other 1585 geometries are
        // 19.98 MB decoded for routes behind an unticked box. ensureFeeds below fetches a mode's
        // geometry when it is switched on. The metadata and schedule that come back cover EVERY feed,
        // so the filter still lists every mode with its real route count.
        getMainShapes(DEFAULT_SHOWN_FEEDS),
      ]);
      if (cancelled) return;
      if (routes) setRouteMap(routes);
      if (mainShapes) {
        setShapesMap(mainShapes.shapesMap);
        setShapeMetaMap(mainShapes.metaMap);
        setPatternSchedule(mainShapes.patternSchedule);
        // Build initial trip→shape index by inverting the metadata map.
        // Representative trip_id per shape — covers most live vehicles.
        const initial = new Map<string, string>();
        for (const [shapeId, meta] of mainShapes.metaMap)
          initial.set(meta.trip_id, shapeId);
        setTripShapeMap(initial);
      }
      if (mainShapes)
        for (const feed of DEFAULT_SHOWN_FEEDS) loaded.current.add(feed);
      if (routes && mainShapes) return;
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

  // Load GTFS stops + TramTracker names together, apply the cleaner tram names in place (the map is
  // freshly fetched and unshared, so no cloning needed) — then this becomes the single retained stop map.
  //
  // Deferred to idle. At 9.45 MB decoded this was the largest thing on the critical path that the map
  // does not actually need to draw: routes and their shapes render without it, and stops matter once
  // there is something to interact with. Over HTTP/1.1's six connections per host it was competing with
  // the two payloads the map cannot start without.
  React.useEffect(() => {
    let cancelled = false;
    const load = () => {
      if (cancelled) return;
      void getUnmappedTramStops().then((stops) => {
        if (!cancelled) setUnmappedTramStops(stops);
      });
      void Promise.all([getStopMap(), getTramStopNames()]).then(
        ([stops, tramNames]) => {
          if (cancelled || !stops) return;
          // Parse the tram stop number from the raw GTFS name's "#45"/"#D2" suffix BEFORE the TramTracker
          // overlay replaces the name (which drops it). Kept for "#45"/"Stop 45" search — see search.ts.
          for (const s of stops.values()) {
            // The tram route stop number, from the raw name: a trailing "#45"/"#D2", or (for ~54 inner
            // stops, e.g. "53A-Matthews Ave/Keilor Rd") a leading "23-"/"53A-" sequence prefix. The
            // (?=\D) guard skips address ranges like "166-180 Dohertys Rd".
            const m =
              s.stop_name?.match(/#([A-Za-z0-9]+)\s*$/) ??
              s.stop_name?.match(/^(\d+[A-Za-z]?)-(?=\D)/);
            if (m) s.designation = m[1];
          }
          // TramTracker's name for each tram stop, kept BESIDE the GTFS one rather than replacing it. The
          // map picks between them: TramTracker's normally (the cleaner "A & B" form), GTFS's in debug
          // mode, where the TramTracker overlay draws its own stops and the two want telling apart.
          if (tramNames)
            for (const [id, name] of tramNames) {
              const s = stops.get(id);
              if (s) s.tt_name = name;
            }
          setStopMap((prev) => {
            if (prev)
              for (const [id, s] of prev) if (!stops.has(id)) stops.set(id, s);
            return stops;
          });
        },
      );
    };
    // typeof, not truthiness: the DOM types declare requestIdleCallback as always present, but Safari
    // has not shipped it. The timeout bounds how long a busy main thread can hold stops back.
    const hasIdle = typeof window.requestIdleCallback === "function";
    const handle = hasIdle
      ? window.requestIdleCallback(load, { timeout: 8_000 })
      : window.setTimeout(load, 1_500);
    return () => {
      cancelled = true;
      if (hasIdle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, []);

  /**
   * Make sure these feeds' geometry is loaded, fetching whatever is missing.
   *
   * Called with the set of modes currently switched on (see activeFeeds in maps.tsx), so a mode's routes
   * are drawn the moment it is ticked and never downloaded if it is not.
   */
  const loaded = React.useRef(new Set<string>());
  const ensureFeeds = React.useCallback(async (feeds: Iterable<string>) => {
    const missing = [...feeds].filter((feed) => !loaded.current.has(feed));
    if (missing.length === 0) return;
    // Claimed before the await, or a second call arriving while this one is in flight asks again.
    for (const feed of missing) loaded.current.add(feed);
    const extra = await getFeedGeometry(missing);
    if (!extra) {
      // Let a later toggle retry rather than leaving those routes undrawable for the session.
      for (const feed of missing) loaded.current.delete(feed);
      return;
    }
    setShapesMap((previous) => {
      const merged = new Map(previous);
      for (const [shapeId, shape] of extra) merged.set(shapeId, shape);
      return merged;
    });
  }, []);

  return {
    routeMap,
    shapesMap,
    shapeMetaMap,
    tripShapeMap,
    setTripShapeMap,
    stopMap,
    unmappedTramStops,
    patternSchedule,
    ensureFeeds,
  };
}
