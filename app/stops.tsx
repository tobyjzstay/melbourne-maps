import { Feed } from "@/types/feed";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MODES } from "./lib/modes";
import { MapContext, SelectedContext } from "./maps";
import { getRouteColors, getStopTimesForTrip, ZIndexLayer } from "./util";

const MIN_ZOOM = 15;
const LABEL_ZOOM = 15;
const FOCUS_ZOOM = 16; // matches the info-panel stop focus

const SOURCE = "stops-source";
const CIRCLE = "stops-circle";
const LABEL = "stops-label";
const SELECTED_LABEL = "stops-selected-label";
const PLATFORM = "stops-platform";

// Rail / regional-rail modes — the stops that show a platform number (GTFS platform_code).
const RAIL_MODES = new Set<string>([Feed.Train, Feed.RegionalTrain]);

type Filter = Parameters<maplibregl.Map["setFilter"]>[1];
const HIDDEN: maplibregl.FilterSpecification = ["in", ["get", "stop_id"], ["literal", []]];

// MapLibre match expression: stop circle border colour by transport mode.
// Pairs are [feed (= route_type string), color] from MODES, with a grey fallback.
const MODE_COLOR_EXPR = [
  "match",
  ["get", "mode"],
  ...MODES.flatMap((m) => [m.feed, m.color]),
  "#71717a",
] as unknown as maplibregl.ExpressionSpecification;

// Browse-mode stroke colour: rail-replacement bus stops use the replacement colour
// (matching their route lines) instead of the metro blue their mode would give.
const STROKE_COLOR_EXPR = [
  "case",
  ["==", ["get", "rr"], true],
  COLORS.alert.disruption,
  MODE_COLOR_EXPR,
] as unknown as maplibregl.ExpressionSpecification;

// Rail-replacement bus stops are dedicated stops (served only by the "-R" routes),
// named "… Rail Replacement Bus Stop"; tag them so they colour distinctly.
const isRailReplacementStop = (name: string | undefined): boolean => /rail replacement bus stop/i.test(name ?? "");

// Mode stacking order (same source of truth as routes/markers): each mode's
// index in MODES. Used to sort stop circles so higher-priority modes sit on top.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));

export function Stops() {
  const { map, stopMap, routeMap, shapeMetaMap, tripShapeMap, activeFeeds, futureStopsByRoute } =
    React.useContext(MapContext);
  const { selected, setSelected } = React.useContext(SelectedContext);
  const { trip, vehicle, stop } = selected;

  // route_id → a representative trip_id (prefer the "main" shape), so a vehicle we
  // can't resolve to a specific static trip can still fall back to its route's
  // stopping pattern.
  const routeRepTrip = React.useMemo(() => {
    const best = new Map<string, { trip: string; score: number }>();
    if (shapeMetaMap)
      for (const meta of shapeMetaMap.values()) {
        if (!meta.route_id || !meta.trip_id) continue;
        // Prefer a "main" shape, then the most-served pattern (pat_trips) — avoids
        // picking a sparse short-working as the route's representative.
        const score = (meta.kind === "main" ? 1e6 : 0) + (meta.trips ?? 0);
        const cur = best.get(meta.route_id);
        if (!cur || score > cur.score) best.set(meta.route_id, { trip: meta.trip_id, score });
      }
    const m = new Map<string, string>();
    for (const [rid, v] of best) m.set(rid, v.trip);
    return m;
  }, [shapeMetaMap]);

  // When a vehicle is selected without an explicit trip, resolve the shape/route
  // via tripShapeMap → shapeMetaMap so stops highlight correctly.
  const vehicleTripId = !trip ? vehicle?.trip?.tripId : undefined;
  const vehicleShapeId = vehicleTripId ? tripShapeMap?.get(vehicleTripId) : undefined;
  const vehicleMeta = vehicleShapeId ? shapeMetaMap?.get(vehicleShapeId) : undefined;

  // V/Line (regional) live trip_ids reference a service period absent from the static
  // feed, so they never resolve to a static trip/shape. The feed still carries a real
  // route_id for rail, so fall back to it and to that route's representative trip.
  const feedRouteId = vehicle?.trip?.routeId ?? undefined;
  const knownFeedRoute = feedRouteId && routeMap?.has(feedRouteId) ? feedRouteId : undefined;

  const resolvedRouteId = trip?.route_id ?? vehicleMeta?.route_id ?? knownFeedRoute;
  const resolvedTripId =
    trip?.trip_id ?? vehicleMeta?.trip_id ?? (resolvedRouteId ? routeRepTrip.get(resolvedRouteId) : undefined);

  // Future lines (SRL, MAR) have no GTFS stop_times; their served stations come
  // from the curated per-phase list instead of a stop-times fetch.
  const futureStopIds = resolvedRouteId ? futureStopsByRoute?.get(resolvedRouteId) : undefined;

  const token = resolvedTripId ? `${resolvedTripId}:${vehicle?.vehicle?.id ?? ""}` : null;

  const routeColor = React.useMemo(() => {
    const route = resolvedRouteId && routeMap ? routeMap.get(resolvedRouteId) : undefined;
    return route ? getRouteColors(route).polylineColor : null;
  }, [resolvedRouteId, routeMap]);

  // Resolve stop IDs for the selected route/vehicle by fetching the trip's stop
  // times on demand (GTFS stop_times, ordered by sequence) — no upfront map.
  const [stored, setStored] = React.useState<{ token: string; ids: Set<string> } | null>(null);
  React.useEffect(() => {
    if (!token || !resolvedTripId || futureStopIds) return; // SRL uses its curated list, no fetch
    let cancelled = false;
    getStopTimesForTrip(resolvedTripId).then((stopTimes) => {
      if (cancelled || !stopTimes) return;
      const ids = stopTimes.map((st) => st.stop_id).filter((id): id is string => !!id);
      // No stop times for this trip → leave renderIds null so the browse-mode
      // filter stays active rather than hiding all stops.
      if (ids.length === 0) return;
      setStored({ token, ids: new Set(ids) });
    });
    return () => {
      cancelled = true;
    };
  }, [token, resolvedTripId, futureStopIds]);

  const renderIds = React.useMemo(
    () => (futureStopIds ? new Set(futureStopIds) : stored && stored.token === token ? stored.ids : null),
    [futureStopIds, stored, token],
  );

  // ─── Add stops source + layers once when stopMap loads ───────────────────────
  React.useEffect(() => {
    if (!map || !stopMap) return;
    if (map.getSource(SOURCE)) return;

    // One feature per (stop, mode). A stop served by several modes (e.g. a rail
    // interchange used by metro + regional) emits one feature per mode, stacked
    // at the same coordinate, so each can be filtered independently by mode.
    const features: object[] = [];
    stopMap.forEach((stop, id) => {
      if (stop.stop_lat == null || stop.stop_lon == null) return;
      // Boardable stops only. location_type 1/2/3/4 are parent stations, entrances,
      // generic nodes (lifts, taxi ranks, drop-offs, park & ride, concourses) and
      // boarding areas — none are boarded, so they'd just clutter every station. (The
      // vic:rail accessibility feed, which is all of these, is already excluded from
      // the stops payload server-side — see TABLE_WHERE in app/api/util.ts.)
      if (Number(stop.location_type ?? 0) !== 0) return;
      // `modes` is authoritative (rail modes are reclassified from actual service at
      // ingest — see scripts/reclassify-rail-stops.ts). An explicitly-empty modes list
      // means nothing serves this stop (e.g. an unused duplicate station platform), so
      // skip it; only fall back to feed for stops that never had modes computed.
      const modes = stop.modes ?? (stop.feed ? [stop.feed] : []);
      if (modes.length === 0) return;
      for (const mode of modes) {
        features.push({
          type: "Feature",
          // Stack stops by mode (trams on top, …) — negated rank because MapLibre
          // draws higher circle-sort-key on top. Keeps stops consistent with the
          // route lines and vehicle markers.
          properties: {
            stop_id: id,
            name: stop.stop_name ?? "",
            mode,
            rr: isRailReplacementStop(stop.stop_name),
            // Platform number shown inside the circle for rail platforms (empty → no label). Only
            // rail/regional modes carry it; the source feed leaves many regional platforms blank.
            platform: RAIL_MODES.has(mode) ? (stop.platform_code ?? "") : "",
            sortKey: -(MODE_RANK.get(mode) ?? MODES.length),
          },
          geometry: { type: "Point", coordinates: [stop.stop_lon, stop.stop_lat] },
        });
      }
    });

    map.addSource(SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features } as Parameters<maplibregl.GeoJSONSource["setData"]>[0],
    });

    map.addLayer(
      {
        id: CIRCLE,
        type: "circle",
        source: SOURCE,
        minzoom: MIN_ZOOM,
        layout: { "circle-sort-key": ["get", "sortKey"] },
        // Hollow stop circle (PTV MSG p.167): white fill of diameter x (circle-radius = x/2) with a
        // 1/3 x ring. The ring colour is the mode colour in browse mode, the route colour when a
        // route is selected (set in the effect below).
        paint: {
          "circle-color": COLORS.white,
          "circle-radius": MAP.stroke.stop.fill / 2,
          "circle-stroke-width": MAP.stroke.stop.ring,
          "circle-stroke-color": STROKE_COLOR_EXPR,
        },
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );

    // Platform number centred inside the circle (rail platforms only — empty `platform` renders
    // nothing). Follows the same visibility filter as the circle; always shown (allow-overlap) so
    // every platform in a cluster keeps its number.
    map.addLayer(
      {
        id: PLATFORM,
        type: "symbol",
        source: SOURCE,
        minzoom: MIN_ZOOM,
        layout: {
          "text-field": ["get", "platform"],
          "text-font": [MAP.font],
          "text-size": 9,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": COLORS.map.text,
          "text-halo-color": COLORS.white,
          "text-halo-width": 1,
        },
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    map.addLayer(
      {
        id: LABEL,
        type: "symbol",
        source: SOURCE,
        minzoom: LABEL_ZOOM,
        layout: {
          "text-field": ["get", "name"],
          "text-font": [MAP.font],
          "text-size": 11,
          "text-anchor": "top",
          "text-offset": [0, 0.5],
          "text-max-width": 8,
        },
        paint: {
          "text-color": "#e4e4e7",
          "text-halo-color": "#09090b",
          "text-halo-width": 1,
        },
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    // Selected-stop label: same style as LABEL but always available (not tied to a
    // route selection), filtered to the currently-selected stop (see effect below).
    map.addLayer(
      {
        id: SELECTED_LABEL,
        type: "symbol",
        source: SOURCE,
        minzoom: MIN_ZOOM,
        layout: {
          "text-field": ["get", "name"],
          "text-font": [MAP.font],
          "text-size": 11,
          "text-anchor": "top",
          "text-offset": [0, 0.5],
          "text-max-width": 8,
        },
        paint: {
          "text-color": "#e4e4e7",
          "text-halo-color": "#09090b",
          "text-halo-width": 1,
        },
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    // Hover → native tooltip (title) with the stop name + pointer cursor.
    // Click → select the stop and pan/zoom to it (like focusing it in the panel).
    const onMove = (e: maplibregl.MapLayerMouseEvent) => {
      map.getCanvas().style.cursor = "pointer";
      map.getCanvas().title = (e.features?.[0]?.properties?.name as string | undefined) ?? "";
    };
    const onLeave = () => {
      map.getCanvas().style.cursor = "";
      map.getCanvas().title = "";
    };
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.stop_id as string | undefined;
      const s = id ? stopMap.get(id) : undefined;
      if (!s) return;
      setSelected({ stop: s });
      if (s.stop_lat != null && s.stop_lon != null) {
        // flyTo eases pan + zoom together (setZoom snapped zoom, then panTo jumped in).
        map.flyTo({ center: [s.stop_lon, s.stop_lat], zoom: Math.max(map.getZoom() ?? 0, FOCUS_ZOOM) });
      }
    };
    map.on("mousemove", CIRCLE, onMove);
    map.on("mouseleave", CIRCLE, onLeave);
    map.on("click", CIRCLE, onClick);

    return () => {
      try {
        map.off("mousemove", CIRCLE, onMove);
        map.off("mouseleave", CIRCLE, onLeave);
        map.off("click", CIRCLE, onClick);
        if (map.getLayer(SELECTED_LABEL)) map.removeLayer(SELECTED_LABEL);
        if (map.getLayer(PLATFORM)) map.removeLayer(PLATFORM);
        if (map.getLayer(LABEL)) map.removeLayer(LABEL);
        if (map.getLayer(CIRCLE)) map.removeLayer(CIRCLE);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      } catch {
        // Map was already removed (e.g. during HMR) — nothing to clean up.
      }
    };
  }, [map, stopMap, setSelected]);

  // ─── Sync filters/appearance with current selection ──────────────────────────
  React.useEffect(() => {
    if (!map || !map.getLayer(CIRCLE)) return;

    if (renderIds) {
      const ids = [...renderIds];
      const filter: Filter = ["in", ["get", "stop_id"], ["literal", ids]];
      map.setFilter(CIRCLE, filter);
      map.setFilter(LABEL, filter);
      map.setFilter(PLATFORM, filter);
      map.setPaintProperty(CIRCLE, "circle-stroke-color", routeColor);
      map.setLayerZoomRange(CIRCLE, 0, 24);
      map.setLayerZoomRange(LABEL, LABEL_ZOOM, 24);
      map.setLayerZoomRange(PLATFORM, MIN_ZOOM, 24);
    } else if (token) {
      // A selection is active but its stops haven't resolved yet — keep the
      // current filter rather than flashing every stop back on during the switch.
      return;
    } else {
      // No selection: show stops whose mode still has a visible route, coloured by
      // mode. A stop shared across modes has one feature per mode, so it stays
      // visible as long as any of its modes is active.
      const modeFilter: Filter = ["in", ["get", "mode"], ["literal", [...activeFeeds]]];
      map.setFilter(CIRCLE, modeFilter);
      map.setFilter(LABEL, HIDDEN);
      map.setFilter(PLATFORM, modeFilter);
      map.setPaintProperty(CIRCLE, "circle-stroke-color", STROKE_COLOR_EXPR);
      map.setLayerZoomRange(CIRCLE, MIN_ZOOM, 24);
      map.setLayerZoomRange(LABEL, 24, 24);
      map.setLayerZoomRange(PLATFORM, MIN_ZOOM, 24);
    }
  }, [map, stopMap, renderIds, routeColor, activeFeeds, token]);

  // ─── Selected stop → keep its label shown ────────────────────────────────────
  React.useEffect(() => {
    if (!map || !map.getLayer(SELECTED_LABEL)) return;
    map.setFilter(SELECTED_LABEL, stop?.stop_id ? (["==", ["get", "stop_id"], stop.stop_id] as Filter) : HIDDEN);
  }, [map, stop]);

  return null;
}
