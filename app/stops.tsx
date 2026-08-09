import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP, STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MODES } from "./lib/modes";
import { buildRailClusters, RAIL_MODES } from "./lib/rail-clusters";
import { MapContext, SelectedContext } from "./maps";
import { formatStopName, getRouteColors, getStopTimesForTrip, isRailReplacementStop, ZIndexLayer } from "./util";

const SOURCE = "stops-source";
const CIRCLE = "stops-circle";
const LABEL = "stops-label";
const SELECTED_LABEL = "stops-selected-label";
const SELECTED_CIRCLE = "stops-selected-circle";
const PLATFORM = "stops-platform";
const SELECTED_PLATFORM = "stops-selected-platform";

// Stop text (PTV MSG p.167): font height = the stop circle diameter (fill + 2·ring); the label sits
// STROKE.route clear of the circle, horizontally centred on it (text-anchor "top" → below, centred);
// default PTV text colour, no halo. text-offset is in ems, so the pixel gap is divided by the size.
const LABEL_SIZE = (MAP.stroke.stop.fill + 2 * MAP.stroke.stop.ring);
const LABEL_OFFSET: [number, number] = [0, (LABEL_SIZE / 2 + STROKE.route) / LABEL_SIZE];
const LABEL_PAINT = { "text-color": COLORS.map.text };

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

    // Stops that belong to a multi-platform rail cluster — labelled "Platform X" and given the
    // station's name via the cluster hull, instead of repeating the station name per platform.
    const clusterStopIds = new Set(buildRailClusters(stopMap).flatMap((c) => c.stops.map((s) => s.stop_id)));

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
      const rr = isRailReplacementStop(stop.stop_name);
      for (const mode of modes) {
        features.push({
          type: "Feature",
          // Stack stops by mode (trams on top, …) — negated rank because MapLibre
          // draws higher circle-sort-key on top. Keeps stops consistent with the
          // route lines and vehicle markers.
          properties: {
            stop_id: id,
            name: formatStopName(stop.stop_name),
            mode,
            rr,
            // In a multi-platform rail cluster → labelled "Platform X" + the station name comes from
            // the cluster hull, so its own name label is suppressed (see the sync effect).
            cluster: clusterStopIds.has(id),
            // "Platform X" label for rail platforms (empty → no label). Only rail/regional modes
            // carry platform_code; the source feed leaves many regional platforms (e.g. Southern
            // Cross) blank. Rail-replacement bus stops carry a bogus platform_code ("Replacement
            // bus") — exclude them so they render as a normal stop, not "Platform Replacement bus".
            platform: !rr && RAIL_MODES.has(mode) && stop.platform_code ? `Platform ${stop.platform_code}` : "",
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
        minzoom: MAP.zoom.stop,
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

    // The selected stop's circle, always rendered regardless of zoom (like the selected route line).
    // The base CIRCLE has a minzoom, so a selected stop would vanish when zoomed out; this keeps it
    // visible. Same style as CIRCLE; filtered to the selected stop_id in the effect below.
    map.addLayer(
      {
        id: SELECTED_CIRCLE,
        type: "circle",
        source: SOURCE,
        layout: { "circle-sort-key": ["get", "sortKey"] },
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

    // "Platform X" labels below each circle. PLATFORM shows cluster platforms from MAP.zoom.stopLabel
    // in (browse); SELECTED_PLATFORM shows a selected station's platforms at any zoom (no minzoom, so
    // they persist when zoomed out). allow-overlap so every platform in a cluster keeps its label.
    const platformLayout = {
      "text-field": ["get", "platform"] as maplibregl.ExpressionSpecification,
      "text-font": [MAP.font],
      "text-size": LABEL_SIZE,
      "text-anchor": "top" as const,
      "text-offset": LABEL_OFFSET,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    };
    const platformPaint = LABEL_PAINT;
    map.addLayer(
      { id: PLATFORM, type: "symbol", source: SOURCE, minzoom: MAP.zoom.stopLabel, layout: platformLayout, paint: platformPaint, filter: HIDDEN },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );
    map.addLayer(
      { id: SELECTED_PLATFORM, type: "symbol", source: SOURCE, layout: platformLayout, paint: platformPaint, filter: HIDDEN },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    map.addLayer(
      {
        id: LABEL,
        type: "symbol",
        source: SOURCE,
        minzoom: MAP.zoom.stopLabel,
        layout: {
          "text-field": ["get", "name"],
          "text-font": [MAP.font],
          "text-size": LABEL_SIZE,
          "text-anchor": "top",
          "text-offset": LABEL_OFFSET,
          "text-max-width": 8,
        },
        paint: LABEL_PAINT,
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    // Selected-stop label: same style as LABEL but always available (not tied to a route selection)
    // and rendered at any zoom (no minzoom), filtered to the currently-selected stop (effect below).
    map.addLayer(
      {
        id: SELECTED_LABEL,
        type: "symbol",
        source: SOURCE,
        layout: {
          // "Platform X" for a rail platform (the `platform` prop), else the stop/station name.
          "text-field": ["case", ["!=", ["get", "platform"], ""], ["get", "platform"], ["get", "name"]],
          "text-font": [MAP.font],
          "text-size": LABEL_SIZE,
          "text-anchor": "top",
          "text-offset": LABEL_OFFSET,
          "text-max-width": 8,
        },
        paint: LABEL_PAINT,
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
        map.flyTo({ center: [s.stop_lon, s.stop_lat], zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.stop) });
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
        if (map.getLayer(SELECTED_PLATFORM)) map.removeLayer(SELECTED_PLATFORM);
        if (map.getLayer(PLATFORM)) map.removeLayer(PLATFORM);
        if (map.getLayer(SELECTED_CIRCLE)) map.removeLayer(SELECTED_CIRCLE);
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
      map.setFilter(PLATFORM, HIDDEN); // a route is selected — cluster platform labels off
      map.setPaintProperty(CIRCLE, "circle-stroke-color", routeColor);
      map.setLayerZoomRange(CIRCLE, 0, 24);
      map.setLayerZoomRange(LABEL, MAP.zoom.stop, 24);
    } else if (token) {
      // A selection is active but its stops haven't resolved yet — keep the
      // current filter rather than flashing every stop back on during the switch.
      return;
    } else {
      // No route selected: show stops whose mode still has a visible route, coloured by mode. A stop
      // shared across modes has one feature per mode, so it stays visible while any mode is active.
      const modeFilter: Filter = ["in", ["get", "mode"], ["literal", [...activeFeeds]]];
      map.setFilter(CIRCLE, modeFilter);
      map.setPaintProperty(CIRCLE, "circle-stroke-color", STROKE_COLOR_EXPR);
      map.setLayerZoomRange(CIRCLE, MAP.zoom.stop, 24);
      // Name labels (from MAP.zoom.stopLabel in) only when nothing is selected, and NOT for cluster
      // platforms — those get "Platform X" (below) + the cluster's own name label. When a stop or
      // station is selected, the always-on SELECTED_LABEL / cluster label shows it instead.
      const nothingSelected = !stop && !selected.station;
      const nonCluster: Filter = ["all", modeFilter, ["!", ["get", "cluster"]]];
      map.setFilter(LABEL, nothingSelected ? nonCluster : HIDDEN);
      map.setLayerZoomRange(LABEL, nothingSelected ? MAP.zoom.stopLabel : 24, 24);
      // Cluster platforms show "Platform X" from MAP.zoom.stopLabel in (matches the cluster name).
      map.setFilter(PLATFORM, ["all", modeFilter, ["get", "cluster"]] as Filter);
    }
  }, [map, stopMap, renderIds, routeColor, activeFeeds, token, stop, selected.station]);

  // ─── Selected stop / station → keep its circle(s) + platform number(s) shown at any zoom ─────
  React.useEffect(() => {
    if (!map || !map.getLayer(SELECTED_CIRCLE)) return;
    // Circles to keep rendered regardless of zoom: every platform of a selected station, or the one
    // selected stop (the base circle layer has a minzoom, so this keeps them visible).
    const stationIds = selected.station?.stopIds;
    const circleIds = stationIds ?? (stop?.stop_id ? [stop.stop_id] : []);
    map.setFilter(
      SELECTED_CIRCLE,
      circleIds.length ? (["in", ["get", "stop_id"], ["literal", circleIds]] as Filter) : HIDDEN,
    );
    // "Platform X" labels only for a selected station's children (the cluster's platforms).
    if (map.getLayer(SELECTED_PLATFORM))
      map.setFilter(
        SELECTED_PLATFORM,
        stationIds?.length ? (["in", ["get", "stop_id"], ["literal", stationIds]] as Filter) : HIDDEN,
      );
    // The name label is only for a single selected stop — not every platform of a station.
    if (map.getLayer(SELECTED_LABEL))
      map.setFilter(SELECTED_LABEL, stop?.stop_id ? (["==", ["get", "stop_id"], stop.stop_id] as Filter) : HIDDEN);
  }, [map, stop, selected.station]);

  return null;
}
