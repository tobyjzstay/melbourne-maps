import { Stop } from "@/types/stop";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP, STROKE } from "../constants";
import { insertMapLayerBefore } from "../lib/layer-order";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { MODES } from "../lib/modes";
import { NIGHT_ROUTE_IDS } from "../lib/night-routes";
import { buildRailStations, RAIL_MODES } from "../lib/rail-stations";
import { getRouteColors } from "../lib/routes";
import { stopDisplayName } from "../lib/stop-name";
import {
  fansOutToVariant,
  mergeGroupShapeIds,
  routeRepScore,
} from "../lib/variants";
import { ZIndexLayer } from "../lib/z-index";
import { MapContext, SelectedContext } from "./maps";
import { setRenderedStops } from "../lib/rendered-stops";
import { useTramPattern } from "../lib/tram-pattern";
import {
  focusZoom,
  getFitOffset,
  hasMapRoom,
  useCompact,
  useSheetHalfHeight,
} from "../hooks/useLayoutMode";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { getStopTimes } from "../util";
import { buildRouteTicks } from "../lib/route-ticks";
import type { ShapeRender } from "@/types/shape";

const SOURCE = SOURCES.stops;
const CIRCLE = LAYERS.stops.circle;
const LABEL = LAYERS.stops.label;
const SELECTED_LABEL = LAYERS.stops.selectedLabel;
const SELECTED_CIRCLE = LAYERS.stops.selectedCircle;
const PLATFORM = LAYERS.stops.platform;
const SELECTED_PLATFORM = LAYERS.stops.selectedPlatform;

// Stop text (PTV MSG p.167): font height = the stop circle diameter (`label` in stopCircle), default text
// colour, no halo. text-offset is in ems, so the gap (half the circle plus a route stroke) is derived from
// the diameter; a fixed one would leave a grown circle covering its label.
const labelGap = (diameter: number) => (diameter / 2 + STROKE.route) / diameter;
const LABEL_PAINT = { "text-color": COLORS.map.text };

// MapLibre eases paint properties over 300 ms by default, so a density-switch resize would slide every stop's
// radius, which reads as a glitch. (text-size is a layout property and never transitions.)
const NO_TRANSITION = { duration: 0, delay: 0 };
const CIRCLE_TRANSITIONS = {
  "circle-radius-transition": NO_TRANSITION,
  "circle-stroke-width-transition": NO_TRANSITION,
};

/** Stops lie in the map plane, leaning with a pitched view. MapLibre's default "viewport" stands them up to face
 *  the camera, floating over a tilted street and disagreeing with their map-aligned direction ticks. */
const PITCH_WITH_MAP = { "circle-pitch-alignment": "map" } as const;

// Label placement (PTV MSG p.162): on the side of the stop away from its route line, opposite its direction
// tick, snapped to a cardinal (`dir`, from buildRouteTicks; "S", below, by default).
const LABEL_ANCHOR_EXPR = [
  "match",
  ["get", "dir"],
  "N",
  "bottom",
  "E",
  "left",
  "W",
  "right",
  "top", // "S" (and default)
] as unknown as maplibregl.ExpressionSpecification;
const labelOffsetExpr = (diameter: number) => {
  const gap = labelGap(diameter);
  return [
    "match",
    ["get", "dir"],
    "N",
    ["literal", [0, -gap]],
    "E",
    ["literal", [gap, 0]],
    "W",
    ["literal", [-gap, 0]],
    ["literal", [0, gap]], // "S" (and default)
  ] as unknown as maplibregl.ExpressionSpecification;
};
const LABEL_JUSTIFY_EXPR = [
  "match",
  ["get", "dir"],
  "E",
  "left",
  "W",
  "right",
  "center", // N/S (and default)
] as unknown as maplibregl.ExpressionSpecification;

type Filter = Parameters<maplibregl.Map["setFilter"]>[1];
const HIDDEN: maplibregl.FilterSpecification = [
  "in",
  ["get", "stop_id"],
  ["literal", []],
];

// Stop ring colour by mode, grey fallback. Rail-replacement bus stops carry the Replacement Bus mode (stamped
// by fixReplacementBusModes), so they get its alert orange.
const MODE_COLOR_EXPR = [
  "match",
  ["get", "mode"],
  ...MODES.flatMap((m) => [m.feed, m.color]),
  "#71717a",
] as unknown as maplibregl.ExpressionSpecification;

// Each mode's index in MODES: the stacking order shared with route lines and vehicle markers.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));

// Recolours direction ticks in the service-network view; the same values as MODE_COLORS in app/lib/modes.ts.
const MODE_NETWORK_COLOR = new Map<string, string>(
  MODES.map((m) => [m.feed, m.color]),
);

// ─── Stop direction ticks (experimental) ────────────────────────────────────────
// A tick on each route polyline at the point nearest each of its stops, pointing toward the stop. Drawn from
// the centreline, so its length includes the selected line's half-width (MAP.stroke.tick.gap) and it still
// pokes `reach` past the edge. Points come from buildRouteTicks.
const TICK_SOURCE = SOURCES.stopTicks;
const TICK_LAYER = LAYERS.stopTicks.symbol;
// The selected route's terminus caps, drawn above the selection highlight, which buries the base TICK_LAYER
// (that one sits under the polylines). Only its filter differs.
const TICK_TERMINUS_LAYER = LAYERS.stopTicks.terminusSelected;
const MATCH_NONE: maplibregl.FilterSpecification = [
  "in",
  ["get", "shape_id"],
  ["literal", []],
];
const TICK_IMAGE_ID = "stop-tick";
// Terminus cap: a flat bar centred across the line, reaching `reach` past each edge, like the stop-timeline
// terminus.
const CAP_IMAGE_ID = "stop-tick-cap";
// Selected-route variants, scaled by SEL_SCALE to match the thicker selected line.
const TICK_SEL_IMAGE_ID = "stop-tick-sel";
const CAP_SEL_IMAGE_ID = "stop-tick-cap-sel";
const SEL_SCALE = MAP.stroke.selected / STROKE.route / 2;
const TICK_W = MAP.stroke.tick.width; // thickness along the line
const TICK_LEN = MAP.stroke.tick.gap + MAP.stroke.tick.reach; // tick length from the centreline
const CAP_LEN = 2 * TICK_LEN; // terminus cap length, centred on the line

const tickImageExpr = (selected: boolean): maplibregl.ExpressionSpecification =>
  [
    "case",
    ["==", ["get", "terminus"], true],
    selected ? CAP_SEL_IMAGE_ID : CAP_IMAGE_ID,
    selected ? TICK_SEL_IMAGE_ID : TICK_IMAGE_ID,
  ] as maplibregl.ExpressionSpecification;
// Internal supersample so the SDF has enough resolution for a crisp edge; cancelled by a matching
// pixelRatio in addImage, so the logical size stays TICK_W × len and icon-size is 1.
const TICK_SS = 8;
type GeoJSONData = Parameters<maplibregl.GeoJSONSource["setData"]>[0];

// Filled-rectangle SDF (MapLibre convention: edge 0.5, inside above it), so icon-color can tint each bar.
// Box signed distance: distance to the nearest edge outside, negative inside.
function makeBarImage(
  len: number,
  width: number = TICK_W,
): { data: Uint8Array; height: number; width: number } {
  const w = Math.max(1, Math.round(width * TICK_SS));
  const h = Math.max(1, Math.round(len * TICK_SS));
  const radius = TICK_SS / 2;
  const halfW = w / 2;
  const halfH = h / 2;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const qx = Math.abs(x + 0.5 - halfW) - halfW;
      const qy = Math.abs(y + 0.5 - halfH) - halfH;
      const signed =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0);
      const a = Math.max(
        0,
        Math.min(255, Math.round(255 * (0.5 - signed / (2 * radius)))),
      );
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = a;
    }
  }
  return { width: w, height: h, data };
}

// One feature per (stop, mode), stacked at the same coordinate so each mode filters independently. `dirs`
// (stop_id → "N"/"E"/"S"/"W") sets each label's side; "S" (below) until the ticks are built.
function buildStopFeatures(
  stopMap: Map<string, Stop>,
  dirs?: Record<string, string> | null,
): object[] {
  // Stops that belong to a multi-platform rail station — labelled "Platform X" and given the
  // station's name via the station hull, instead of repeating the station name per platform.
  const stationStopIds = new Set(
    buildRailStations(stopMap).flatMap((c) => c.stops.map((s) => s.id)),
  );
  const features: object[] = [];
  stopMap.forEach((stop, id) => {
    if (stop.lat == null || stop.lon == null) return;
    // Boardable stops only: location_type 1-4 (parent stations, entrances, generic nodes, boarding areas) would
    // clutter every station.
    if (Number(stop.locationType ?? 0) !== 0) return;
    // `modes` is authoritative (reclassified from actual service at ingest, see scripts/fix-rail-stops.ts); an
    // empty list means nothing serves the stop. Only stops that never had modes computed fall back to feed.
    const modes = stop.modes ?? (stop.feed ? [stop.feed] : []);
    if (modes.length === 0) return;
    for (const mode of modes) {
      features.push({
        id: `${id}\u001f${mode}`,
        type: "Feature",
        // sortKey is the negated mode rank, since MapLibre draws a higher circle-sort-key on top.
        properties: {
          stop_id: id,
          // `gtfsName` is the debug-mode label field; both hold the one resolved name.
          name: stopDisplayName(stop),
          gtfsName: stopDisplayName(stop),
          mode,
          dir: dirs?.[id] ?? "S",
          // In a multi-platform station: the hull carries the name, so this stop's is suppressed.
          station: stationStopIds.has(id),
          // Rail modes only: rail-replacement bus stops carry a bogus platform_code ("Replacement bus") but not
          // a rail mode. Many regional platforms (e.g. Southern Cross) have none.
          platform:
            RAIL_MODES.has(mode) && stop.platformCode
              ? `Platform ${stop.platformCode}`
              : "",
          sortKey: -(MODE_RANK.get(mode) ?? MODES.length),
        },
        geometry: {
          type: "Point",
          coordinates: [stop.lon, stop.lat],
        },
      });
    }
  });
  return features;
}

export function Stops() {
  const {
    map,
    stopMap,
    liveStopMap,
    routeMap,
    renderMeta,
    shapeDetails,
    shapesMap,
    tripShapeMap,
    activeFeeds,
    hiddenIds,
  } = React.useContext(MapContext);
  const { networkModes, showStops, showTicks, nightMode, debugMode } =
    React.useContext(MapSettingsContext);
  const { selected, setSelected } = React.useContext(SelectedContext);
  const { trip, vehicle, stop, departure, ttStop } = selected;
  // The sheet's live mid height — the focus effect re-runs when it settles (see below).
  const sheetHalfHeight = useSheetHalfHeight();
  // Drives the stop circle's size, and the label's with it — see the effect below.
  const compact = useCompact();

  // route_id → its highest-scoring held shape's trip (routeRepScore), so a vehicle that resolves to no static
  // trip can still fall back to its route's stopping pattern.
  const routeRepTrip = React.useMemo(() => {
    const best = new Map<string, { score: number; tripId: string }>();
    for (const detail of shapeDetails.values()) {
      if (!detail.routeId || !detail.tripId) continue;
      const score = routeRepScore(detail);
      const current = best.get(detail.routeId);
      if (!current || score > current.score)
        best.set(detail.routeId, { score, tripId: detail.tripId });
    }
    const m = new Map<string, string>();
    for (const [routeId, pick] of best) m.set(routeId, pick.tripId);
    return m;
  }, [shapeDetails]);

  // When a vehicle is selected without an explicit trip, resolve the shape/route
  // via tripShapeMap → shapeDetails so stops highlight correctly.
  const vehicleTripId = !trip ? vehicle?.trip?.tripId : undefined;
  const vehicleShapeId = vehicleTripId
    ? tripShapeMap?.get(vehicleTripId)
    : undefined;
  const vehicleMeta = vehicleShapeId
    ? shapeDetails?.get(vehicleShapeId)
    : undefined;

  // V/Line (regional) live trip_ids reference a service period absent from the static
  // feed, so they never resolve to a static trip/shape. The feed still carries a real
  // route_id for rail, so fall back to it and to that route's representative trip.
  const feedRouteId = vehicle?.trip?.routeId ?? undefined;
  const knownFeedRoute =
    feedRouteId && routeMap?.has(feedRouteId) ? feedRouteId : undefined;

  const resolvedRouteId =
    trip?.route_id ?? vehicleMeta?.routeId ?? knownFeedRoute;
  const resolvedTripId =
    trip?.trip_id ??
    // The vehicle's own trip, not vehicleMeta.tripId (the shape's representative trip): same pattern, but
    // naming the stand-in made one selection fetch two trips. A trip in tripShapeMap is static by construction.
    (vehicleShapeId ? vehicleTripId : undefined) ??
    vehicleMeta?.tripId ??
    // The live trip id itself (an added "vpt" or V/Line id absent from the static feed), so a trip with no
    // static stop_times shows no route stops rather than a substituted pattern.
    vehicleTripId ??
    (resolvedRouteId ? routeRepTrip.get(resolvedRouteId) : undefined);
  // Direction ticks filter to this exact shape, so a selected variant shows its own ticks and terminus.
  const resolvedShapeId =
    trip?.shape_id ??
    vehicleShapeId ??
    (resolvedTripId ? tripShapeMap?.get(resolvedTripId) : undefined);
  // Mirrors useSelection: a variant fans out to its merge group, a departure is just its own shape. Ticks match
  // by geometry id, so a reissued shape still finds its deduped tick.
  const selectedGeoms = React.useMemo(() => {
    if (!resolvedShapeId) return [];
    const ids =
      shapeDetails && fansOutToVariant({ trip, vehicle, departure })
        ? mergeGroupShapeIds(resolvedShapeId, shapeDetails)
        : [resolvedShapeId];
    const geoms = new Set<number>();
    for (const id of ids) {
      const g = shapeDetails?.get(id)?.geom;
      if (g != null) geoms.add(g);
    }
    return [...geoms];
  }, [resolvedShapeId, trip, vehicle, departure, shapeDetails]);

  const selectionKey = resolvedTripId
    ? `${resolvedTripId}:${vehicle?.vehicle?.id ?? ""}`
    : null;

  const routeColor = React.useMemo(() => {
    const route =
      resolvedRouteId && routeMap ? routeMap.get(resolvedRouteId) : undefined;
    return route ? getRouteColors(route).color : null;
  }, [resolvedRouteId, routeMap]);

  // The selected trip's stops, fetched on demand.
  const [stored, setStored] = React.useState<{
    ids: Set<string>;
    selectionKey: string;
  } | null>(null);
  React.useEffect(() => {
    if (!selectionKey || !resolvedTripId) return;
    let cancelled = false;
    getStopTimes(resolvedTripId).then((calls) => {
      if (cancelled || !calls) return; // null = fetch failed → keep current, don't hide on error
      const ids = calls
        .map((call) => call.stopId)
        .filter((id): id is string => !!id);
      // Stored even when empty: a trip with no static stop_times shows no route stops, rather than a
      // substituted or browse stop list.
      setStored({ selectionKey: selectionKey, ids: new Set(ids) });
    });
    return () => {
      cancelled = true;
    };
  }, [selectionKey, resolvedTripId]);

  // The panel's TramTracker-corrected pattern for the selected tram (see setTramPattern) supersedes the static
  // stop_times. The stop layer only: the polyline stays the GTFS shape, so a divergence stays visible.
  const tramPattern = useTramPattern();
  const renderIds = React.useMemo(() => {
    // The panel keys the pattern by tram number, which for a TramTracker-only tram comes from the departure;
    // mirror that or the pattern is ignored exactly when there's no GTFS-R trip to fall back on.
    const vehicleId =
      vehicle?.vehicle?.id ??
      departure?.vehicleRef ??
      (departure?.vehicleNo != null ? String(departure.vehicleNo) : undefined);
    if (tramPattern && vehicleId && tramPattern.token === vehicleId)
      return new Set(tramPattern.stopIds);
    if (stored && stored.selectionKey === selectionKey) return stored.ids;
    // Nothing fetched yet, but /api/shapes ships every shape's stopIds, so the vehicle's own shape answers on
    // the click (identical to /api/stop-times for all 96 vehicles sampled). Never a route fallback: preventing
    // a stand-in pattern is what the fetch's empty-set case is for.
    const ownShapeId = trip?.shape_id ?? vehicleShapeId;
    const known = ownShapeId ? renderMeta?.get(ownShapeId)?.stopIds : undefined;
    return known?.length ? new Set(known) : null;
  }, [
    stored,
    selectionKey,
    tramPattern,
    vehicle,
    departure,
    trip,
    vehicleShapeId,
    renderMeta,
  ]);

  // Read by the click handler through a ref, so it resolves against the current map without the source and its
  // six layers being rebuilt whenever the map changes identity.
  const stopMapRef = React.useRef(stopMap);
  React.useEffect(() => {
    stopMapRef.current = stopMap;
  }, [stopMap]);

  // ─── Add stops source + layers once, when the live stops arrive ──────────────
  // Keyed on readiness, not the stop map: the cleanup removes the source, so a data dep would rebuild the whole
  // layer stack, and the rebuilt source comes back empty while the apply effect sees nothing to re-send.
  const stopsReady = !!liveStopMap;
  React.useEffect(() => {
    if (!map || !stopsReady) return;
    if (map.getSource(SOURCE)) return;

    // Created empty: the apply effect below owns the data.
    map.addSource(SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] } as Parameters<
        maplibregl.GeoJSONSource["setData"]
      >[0],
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
          "circle-radius": MAP.stroke.stop.compact.radius,
          "circle-stroke-width": MAP.stroke.stop.compact.ring,
          ...CIRCLE_TRANSITIONS,
          ...PITCH_WITH_MAP,
          "circle-stroke-color": MODE_COLOR_EXPR,
        },
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );

    // The selected stop's circle, at any zoom: the base CIRCLE has a minzoom. Filtered in the effect below.
    map.addLayer(
      {
        id: SELECTED_CIRCLE,
        type: "circle",
        source: SOURCE,
        layout: { "circle-sort-key": ["get", "sortKey"] },
        paint: {
          "circle-color": COLORS.white,
          "circle-radius": MAP.stroke.stop.compact.radius,
          "circle-stroke-width": MAP.stroke.stop.compact.ring,
          ...CIRCLE_TRANSITIONS,
          ...PITCH_WITH_MAP,
          "circle-stroke-color": MODE_COLOR_EXPR,
        },
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );

    // "Platform X" labels. PLATFORM shows station platforms from MAP.zoom.stopLabel in; SELECTED_PLATFORM a
    // selected station's at any zoom. allow-overlap so every platform in a station keeps its label.
    const platformLayout = {
      "text-field": ["get", "platform"] as maplibregl.ExpressionSpecification,
      "text-font": [MAP.font],
      "text-size": MAP.stroke.stop.compact.label,
      "text-anchor": LABEL_ANCHOR_EXPR,
      "text-offset": labelOffsetExpr(MAP.stroke.stop.compact.diameter),
      "text-justify": LABEL_JUSTIFY_EXPR,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    };
    const platformPaint = LABEL_PAINT;
    map.addLayer(
      {
        id: PLATFORM,
        type: "symbol",
        source: SOURCE,
        minzoom: MAP.zoom.stopLabel,
        layout: platformLayout,
        paint: platformPaint,
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );
    map.addLayer(
      {
        id: SELECTED_PLATFORM,
        type: "symbol",
        source: SOURCE,
        layout: platformLayout,
        paint: platformPaint,
        filter: HIDDEN,
      },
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
          "text-size": MAP.stroke.stop.compact.label,
          "text-anchor": LABEL_ANCHOR_EXPR,
          "text-offset": labelOffsetExpr(MAP.stroke.stop.compact.diameter),
          "text-justify": LABEL_JUSTIFY_EXPR,
          "text-max-width": 8,
        },
        paint: LABEL_PAINT,
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    // The selected stop's label, at any zoom, filtered to it in the effect below.
    map.addLayer(
      {
        id: SELECTED_LABEL,
        type: "symbol",
        source: SOURCE,
        layout: {
          // "Platform X" for a rail platform (the `platform` prop), else the stop/station name.
          "text-field": [
            "case",
            ["!=", ["get", "platform"], ""],
            ["get", "platform"],
            ["get", "name"],
          ],
          "text-font": [MAP.font],
          "text-size": MAP.stroke.stop.compact.label,
          "text-anchor": LABEL_ANCHOR_EXPR,
          "text-offset": labelOffsetExpr(MAP.stroke.stop.compact.diameter),
          "text-justify": LABEL_JUSTIFY_EXPR,
          "text-max-width": 8,
        },
        paint: LABEL_PAINT,
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    // Click only selects. The fly-to lives in the focus effect below, so it reads the sheet's settled mid
    // height after the selection commits instead of racing it.
    const onMove = (e: maplibregl.MapLayerMouseEvent) => {
      map.getCanvas().style.cursor = "pointer";
      map.getCanvas().title =
        (e.features?.[0]?.properties?.name as string | undefined) ?? "";
    };
    const onLeave = () => {
      map.getCanvas().style.cursor = "";
      map.getCanvas().title = "";
    };
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.stop_id as string | undefined;
      const s = id ? stopMapRef.current?.get(id) : undefined;
      if (!s) return;
      setSelected({ stop: s });
    };
    // Every layer from this source. SELECTED_CIRCLE, because with stops toggled off a selected station's
    // platforms render only through it. The labels, because a name is a bigger target than its 12.5px circle,
    // and a click on it fell through to the route line or deselected.
    const HIT_LAYERS = [
      CIRCLE,
      SELECTED_CIRCLE,
      LABEL,
      SELECTED_LABEL,
      PLATFORM,
      SELECTED_PLATFORM,
    ];
    for (const layer of HIT_LAYERS) {
      map.on("mousemove", layer, onMove);
      map.on("mouseleave", layer, onLeave);
      map.on("click", layer, onClick);
    }

    return () => {
      try {
        for (const layer of HIT_LAYERS) {
          map.off("mousemove", layer, onMove);
          map.off("mouseleave", layer, onLeave);
          map.off("click", layer, onClick);
        }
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
  }, [map, stopsReady, setSelected]);

  // Focus a newly-selected stop into the area the panels leave clear. An effect rather than the click handler,
  // so it runs after the selection commits and getFitOffset reads the sheet's settled mid height (layout
  // effects run first) instead of racing it. Mirrors useVehicleFollow.
  //
  // Re-runs on `sheetHalfHeight` to absorb the header resolving a beat later, but only once per stop: re-flying
  // on every later republish would take the camera back long after the user panned away. Math.max so the
  // correction never zooms out.
  //
  // For the 20 TramTracker stops the bridge has no GTFS id for, the target is TramTracker's coordinate.
  const focusedStopRef = React.useRef<{
    corrected: boolean;
    target: unknown;
  } | null>(null);
  // TramTracker's coordinate first, as the panel's Focus button does: the selection came from that marker, and
  // on a bridged stop the two are metres apart.
  const focusTarget = ttStop ?? stop;
  React.useEffect(() => {
    if (!map || !focusTarget) return;
    const [lat, lon] = ttStop
      ? [ttStop.lat, ttStop.lon]
      : [stop?.lat, stop?.lon];
    if (lat == null || lon == null) return;
    void sheetHalfHeight; // dependency-only: re-centre when the settled mid height changes
    const last = focusedStopRef.current;
    if (last?.target === focusTarget) {
      // Same stop → this run is a settle correction. Spend it, or bail if it's already been spent.
      if (last.corrected) return;
      // Nothing to correct into when the sheet covers all but a strip; the offset would only push the stop
      // under it (see hasMapRoom).
      if (!hasMapRoom()) return;
      last.corrected = true;
    } else {
      focusedStopRef.current = { target: focusTarget, corrected: false };
    }
    map.flyTo({
      center: [lon, lat],
      zoom: Math.max(map.getZoom() ?? 0, focusZoom()),
      offset: getFitOffset(),
    });
  }, [map, focusTarget, stop, ttStop, sheetHalfHeight]);

  // ─── Stop circle + label size follow the density switch ──────────────────────
  // The circle is the tap target (no wider hit area), so a finger gets 16px and a mouse keeps 12.5px. Applied
  // here because the layers are built once; every value comes from one number (see stopCircle).
  React.useEffect(() => {
    if (!map || !map.getLayer(CIRCLE)) return;
    const { diameter, radius, ring, label } = compact
      ? MAP.stroke.stop.compact
      : MAP.stroke.stop.roomy;
    for (const layer of [CIRCLE, SELECTED_CIRCLE]) {
      map.setPaintProperty(layer, "circle-radius", radius);
      map.setPaintProperty(layer, "circle-stroke-width", ring);
    }
    // text-size and text-offset are LAYOUT properties, not paint.
    for (const layer of [LABEL, SELECTED_LABEL, PLATFORM, SELECTED_PLATFORM]) {
      map.setLayoutProperty(layer, "text-size", label);
      map.setLayoutProperty(layer, "text-offset", labelOffsetExpr(diameter));
    }
  }, [map, compact, stopMap]);

  // Debug mode labels by `gtfsName`, though since ingest resolves one name per stop it equals `name`.
  React.useEffect(() => {
    if (!map || !map.getLayer(LABEL)) return;
    const field = debugMode ? "gtfsName" : "name";
    map.setLayoutProperty(LABEL, "text-field", ["get", field]);
    map.setLayoutProperty(SELECTED_LABEL, "text-field", [
      "case",
      ["!=", ["get", "platform"], ""],
      ["get", "platform"],
      ["get", field],
    ]);
  }, [map, debugMode, stopMap]);

  // ─── Sync filters/appearance with current selection ──────────────────────────
  React.useEffect(() => {
    if (!map || !map.getLayer(CIRCLE)) return;

    // Publish what this layer is about to draw, for the debug overlays that annotate stops (see
    // app/lib/rendered-stops.ts).
    setRenderedStops(renderIds ?? (showStops ? null : new Set()));

    if (renderIds) {
      const ids = [...renderIds];
      const filter: Filter = ["in", ["get", "stop_id"], ["literal", ids]];
      map.setFilter(CIRCLE, filter);
      map.setFilter(LABEL, filter);
      map.setFilter(PLATFORM, HIDDEN); // a route is selected — station platform labels off
      map.setPaintProperty(CIRCLE, "circle-stroke-color", routeColor);
      map.setLayerZoomRange(CIRCLE, 0, 24);
      map.setLayerZoomRange(LABEL, MAP.zoom.stop, 24);
    } else if (selectionKey) {
      // A selection is active but its stops haven't resolved yet — keep the
      // current filter rather than flashing every stop back on during the switch.
      return;
    } else if (!showStops) {
      // Stops toggled off and nothing selected. A selected route (above) or stop/station (SELECTED_CIRCLE
      // effect below) still shows its stops.
      map.setFilter(CIRCLE, HIDDEN);
      map.setFilter(LABEL, HIDDEN);
      map.setFilter(PLATFORM, HIDDEN);
    } else {
      // No route selected: show stops whose mode still has a visible route, coloured by mode. A stop
      // shared across modes has one feature per mode, so it stays visible while any mode is active.
      const modeFilter: Filter = [
        "in",
        ["get", "mode"],
        ["literal", [...activeFeeds]],
      ];
      map.setFilter(CIRCLE, modeFilter);
      map.setPaintProperty(CIRCLE, "circle-stroke-color", MODE_COLOR_EXPR);
      map.setLayerZoomRange(CIRCLE, MAP.zoom.stop, 24);
      // Name labels (from MAP.zoom.stopLabel in) only when nothing is selected, and NOT for station
      // platforms — those get "Platform X" (below) + the station's own name label. When a stop or
      // station is selected, the always-on SELECTED_LABEL / station label shows it instead.
      const nothingSelected = !stop && !selected.station;
      const nonStation: Filter = ["all", modeFilter, ["!", ["get", "station"]]];
      map.setFilter(LABEL, nothingSelected ? nonStation : HIDDEN);
      map.setLayerZoomRange(
        LABEL,
        nothingSelected ? MAP.zoom.stopLabel : 24,
        24,
      );
      // Station platforms show "Platform X" from MAP.zoom.stopLabel in (matches the station name).
      map.setFilter(PLATFORM, [
        "all",
        modeFilter,
        ["get", "station"],
      ] as Filter);
    }
  }, [
    map,
    stopMap,
    renderIds,
    routeColor,
    activeFeeds,
    selectionKey,
    stop,
    selected.station,
    showStops,
  ]);

  // ─── Selected stop / station → keep its circle(s) + platform number(s) shown at any zoom ─────
  React.useEffect(() => {
    if (!map || !map.getLayer(SELECTED_CIRCLE)) return;
    // Every platform of a selected station, or the one selected stop.
    const stationIds = selected.station?.stopIds;
    const circleIds = stationIds ?? (stop?.id ? [stop.id] : []);
    map.setFilter(
      SELECTED_CIRCLE,
      circleIds.length
        ? (["in", ["get", "stop_id"], ["literal", circleIds]] as Filter)
        : HIDDEN,
    );
    // "Platform X" labels only for a selected station's children (the station's platforms).
    if (map.getLayer(SELECTED_PLATFORM))
      map.setFilter(
        SELECTED_PLATFORM,
        stationIds?.length
          ? (["in", ["get", "stop_id"], ["literal", stationIds]] as Filter)
          : HIDDEN,
      );
    // The name label is only for a single selected stop — not every platform of a station.
    if (map.getLayer(SELECTED_LABEL))
      map.setFilter(
        SELECTED_LABEL,
        stop?.id ? (["==", ["get", "stop_id"], stop.id] as Filter) : HIDDEN,
      );
  }, [map, stop, selected.station]);

  // ─── Direction ticks ─────────────────────────────────────────────────────────
  // Computed from what's loaded (shapes, their stops, route colours); see buildRouteTicks for why not a fetch.
  // A selection's detail overrides the render fields, so its ticks appear with it.
  const tickFields = React.useMemo(() => {
    const merged = new Map<string, ShapeRender>(renderMeta ?? []);
    for (const [shapeId, detail] of shapeDetails) merged.set(shapeId, detail);
    return merged;
  }, [renderMeta, shapeDetails]);
  // A separate memo on purpose: tickFields is a new Map on every selection, but buildRouteTicks returns the
  // previous result when no shape changed. Wrapping it in the same memo re-sent all ~71k tick features on every
  // click.
  const ticks = React.useMemo(
    () => buildRouteTicks(shapesMap, tickFields, stopMap, routeMap),
    [shapesMap, tickFields, stopMap, routeMap],
  );
  const routeTicks = React.useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: ticks.features,
      stopDirs: ticks.stopDirs,
    }),
    [ticks],
  );

  // ─── Stop labels: place each on the side away from its route line (opposite its tick) ─────────────
  const stopDirs = routeTicks.stopDirs;

  const liveStopFeatures = React.useMemo(
    () => (liveStopMap ? buildStopFeatures(liveStopMap, stopDirs) : null),
    [liveStopMap, stopDirs],
  );
  // Apply, skipping a re-send of data the source already holds.
  const appliedStops = React.useRef<{
    live: object[] | null;
    // The source `live` was applied to: a re-created source is empty whatever was sent before.
    source: unknown;
  }>({ source: null, live: null });
  React.useEffect(() => {
    if (!map || !liveStopFeatures) return;
    const src = map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    if (appliedStops.current.source !== src)
      appliedStops.current = { source: src, live: null };
    if (appliedStops.current.live === liveStopFeatures) return;
    src.setData({
      type: "FeatureCollection",
      features: liveStopFeatures,
    } as GeoJSONData);
    appliedStops.current = { source: src, live: liveStopFeatures };
  }, [map, liveStopFeatures]);

  React.useEffect(() => {
    if (!map || map.getLayer(TICK_LAYER)) return;
    if (!map.hasImage(TICK_IMAGE_ID))
      map.addImage(TICK_IMAGE_ID, makeBarImage(TICK_LEN), {
        pixelRatio: TICK_SS,
        sdf: true,
      });
    if (!map.hasImage(CAP_IMAGE_ID))
      map.addImage(CAP_IMAGE_ID, makeBarImage(CAP_LEN), {
        pixelRatio: TICK_SS,
        sdf: true,
      });
    if (!map.hasImage(TICK_SEL_IMAGE_ID))
      map.addImage(
        TICK_SEL_IMAGE_ID,
        makeBarImage(TICK_LEN * SEL_SCALE, TICK_W * SEL_SCALE),
        {
          pixelRatio: TICK_SS,
          sdf: true,
        },
      );
    if (!map.hasImage(CAP_SEL_IMAGE_ID))
      map.addImage(
        CAP_SEL_IMAGE_ID,
        makeBarImage(CAP_LEN * SEL_SCALE, TICK_W * SEL_SCALE),
        {
          pixelRatio: TICK_SS,
          sdf: true,
        },
      );
    if (!map.getSource(TICK_SOURCE))
      map.addSource(TICK_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] } as GeoJSONData,
      });
    map.addLayer(
      {
        id: TICK_LAYER,
        type: "symbol",
        source: TICK_SOURCE,
        minzoom: MAP.zoom.tick,
        layout: {
          "icon-image": tickImageExpr(false),
          // symbol-sort-key mirrors the polylines' sortKey, so on a shared corridor the top route's mark wins,
          // matching the visible line colour.
          "icon-rotate": ["get", "bearing"],
          "icon-rotation-alignment": "map",
          "icon-anchor": [
            "case",
            ["==", ["get", "terminus"], true],
            "center",
            "bottom",
          ],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-size": 1,
          "symbol-sort-key": ["get", "sortKey"],
        },
        paint: { "icon-color": ["get", "color"] },
      },
      // Under the polylines (bottom of the POLYLINE tier), like the direction arrows — so the line
      // covers the tick's inner half and only its reach past the edge shows.
      insertMapLayerBefore(map, ZIndexLayer.POLYLINE),
    );
    // TICK_TERMINUS_LAYER: the selected cap, centre-anchored; empty until the selection effect filters it.
    map.addLayer(
      {
        id: TICK_TERMINUS_LAYER,
        type: "symbol",
        source: TICK_SOURCE,
        minzoom: MAP.zoom.tick,
        layout: {
          "icon-image": tickImageExpr(true),
          "icon-rotate": ["get", "bearing"],
          "icon-rotation-alignment": "map",
          "icon-anchor": "center",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-size": 1,
          "symbol-sort-key": ["get", "sortKey"],
        },
        paint: { "icon-color": ["get", "color"] },
        filter: MATCH_NONE,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    return () => {
      try {
        if (map.getLayer(TICK_TERMINUS_LAYER))
          map.removeLayer(TICK_TERMINUS_LAYER);
        if (map.getLayer(TICK_LAYER)) map.removeLayer(TICK_LAYER);
        if (map.getSource(TICK_SOURCE)) map.removeSource(TICK_SOURCE);
      } catch {
        // Map already torn down (HMR) — nothing to clean up.
      }
    };
  }, [map]);

  // ─── Direction ticks: send the built ticks to the source ────
  React.useEffect(() => {
    if (!map) return;
    const src = map.getSource(TICK_SOURCE) as
      maplibregl.GeoJSONSource | undefined;
    if (src) src.setData(routeTicks as unknown as GeoJSONData);
  }, [map, routeTicks]);

  // ─── Direction ticks: recolour to the mode colour for modes in the service-network view ──────────
  // As the route lines do; other ticks keep their route colour.
  React.useEffect(() => {
    if (!map || !map.getLayer(TICK_LAYER)) return;
    const networked = [...networkModes];
    const iconColor = (
      networked.length > 0
        ? [
            "match",
            ["get", "feed"],
            ...networked.flatMap((f) => [
              f,
              MODE_NETWORK_COLOR.get(f) ?? "#000000",
            ]),
            ["get", "color"],
          ]
        : ["get", "color"]
    ) as maplibregl.ExpressionSpecification;
    map.setPaintProperty(TICK_LAYER, "icon-color", iconColor);
  }, [map, networkModes]);

  // ─── Direction ticks: on/off toggle (the layer's minzoom still gates zoom) ──────────────────────────
  React.useEffect(() => {
    if (!map || !map.getLayer(TICK_LAYER)) return;
    // A sub-toggle of Stops, except with a route selected, when ticks show like its stops.
    const routeSelected = !!(trip ?? vehicle);
    const vis = showTicks && (showStops || routeSelected) ? "visible" : "none";
    map.setLayoutProperty(TICK_LAYER, "visibility", vis);
    if (map.getLayer(TICK_TERMINUS_LAYER))
      map.setLayoutProperty(TICK_TERMINUS_LAYER, "visibility", vis);
  }, [map, showStops, showTicks, trip, vehicle]);

  // ─── Direction ticks follow the route lines ──────────────────────────────────
  // A selection → only its shapes' ticks, drawn larger; browse → main shapes only, minus hidden routes and, in
  // Night Network, non-night routes.
  React.useEffect(() => {
    if (!map || !map.getLayer(TICK_LAYER)) return;
    // `token` alone clears the browse ticks: selectedGeoms is empty until shapeDetails resolves, and holding
    // the browse ticks through that gap left ~380 ms of ticks for lines already hidden. Stop circles do hold,
    // since an empty stop layer is worse than a stale one.
    if (renderIds || selectionKey) {
      // By geometry id, not shape_id, so a reissued shape (same path) still matches its deduped tick.
      const onShape: maplibregl.FilterSpecification = [
        "in",
        ["get", "geom"],
        ["literal", selectedGeoms],
      ];
      map.setFilter(TICK_LAYER, onShape);
      map.setLayoutProperty(TICK_LAYER, "icon-image", tickImageExpr(true)); // larger ticks on the selected route
      // The same shapes' termini, but drawn on TOP of the selection highlight (see TICK_TERMINUS_LAYER).
      if (map.getLayer(TICK_TERMINUS_LAYER))
        map.setFilter(TICK_TERMINUS_LAYER, [
          "all",
          onShape,
          ["==", ["get", "terminus"], true],
        ] as Filter);
    } else {
      const browse: Filter[] = [
        ["==", ["get", "main_line"], true],
        ["!", ["in", ["get", "route_id"], ["literal", [...hiddenIds]]]],
      ];
      if (nightMode)
        browse.push([
          "in",
          ["get", "route_id"],
          ["literal", [...NIGHT_ROUTE_IDS]],
        ]);
      map.setFilter(TICK_LAYER, ["all", ...browse] as Filter);
      map.setLayoutProperty(TICK_LAYER, "icon-image", tickImageExpr(false));
      // No selection → nothing on top (browse termini stay under the lines, via TICK_LAYER).
      if (map.getLayer(TICK_TERMINUS_LAYER))
        map.setFilter(TICK_TERMINUS_LAYER, MATCH_NONE);
    }
  }, [map, renderIds, selectedGeoms, selectionKey, hiddenIds, nightMode]);

  return null;
}
