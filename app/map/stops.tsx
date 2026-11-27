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

// Stop text (PTV MSG p.167): font height = the stop circle diameter — `label` in stopCircle. Default PTV
// text colour, no halo.
//
// The offset has to be derived too, and that one is not optional: text-offset is in EMS, and the pixel
// gap it must produce is "half the circle plus a route stroke". If the circle grew and this stayed put,
// the label would sit on top of it.
const labelGap = (diameter: number) => (diameter / 2 + STROKE.route) / diameter;
const LABEL_PAINT = { "text-color": COLORS.map.text };

// The circle's size changes when the density switch flips, and MapLibre would EASE a paint property to
// its new value over 300ms by default. Every stop on screen sliding to a new radius reads as the map
// glitching, not as a resize, so both properties change instantly. (The label doesn't need this:
// text-size is a LAYOUT property and layout never transitions.)
const NO_TRANSITION = { duration: 0, delay: 0 };
const CIRCLE_TRANSITIONS = {
  "circle-radius-transition": NO_TRANSITION,
  "circle-stroke-width-transition": NO_TRANSITION,
};

/** A stop is painted ON THE GROUND — a dot at a kerb — so it lies in the map plane and leans away with
 *  everything else when the view is pitched. MapLibre defaults `circle-pitch-alignment` to "viewport",
 *  which stands every stop up to face the camera: in a 3D view they floated as flat discs over a tilted
 *  street, and disagreed with their own direction ticks, which are symbols already drawn map-aligned.
 *  (`circle-pitch-scale` is "map" by default, so the perspective SIZING was already right — it was only
 *  the plane that was wrong.) */
const PITCH_WITH_MAP = { "circle-pitch-alignment": "map" } as const;

// Label placement per stop (PTV MSG p.162): the name sits on the side of the stop AWAY from the route
// line — the far side from its direction tick — snapped to a cardinal (`dir` prop, from /api/route-ticks;
// "S" default = below, matching the old fixed placement). N → above, S → below (centred); E → to the
// right (left-aligned), W → to the left (right-aligned). text-anchor/-offset/-justify are data-driven.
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

// MapLibre match expression: stop circle border colour by transport mode, and the browse-mode stroke.
// Pairs are [feed (= route_type string), color] from MODES, with a grey fallback. Rail-replacement bus
// stops land here like anything else — they carry the Replacement Bus mode, whose colour IS the alert
// orange (see fixReplacementBusModes, which stamps it, and COLORS.mode.replacementBus).
const MODE_COLOR_EXPR = [
  "match",
  ["get", "mode"],
  ...MODES.flatMap((m) => [m.feed, m.color]),
  "#71717a",
] as unknown as maplibregl.ExpressionSpecification;

// Mode stacking order (same source of truth as routes/markers): each mode's
// index in MODES. Used to sort stop circles so higher-priority modes sit on top.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));

// Feed → single mode colour, for the "service network" view (mirrors MODE_COLORS in maps.tsx). Used
// to recolour direction ticks to the mode colour when their mode is toggled to the network view.
const MODE_NETWORK_COLOR = new Map<string, string>(
  MODES.map((m) => [m.feed, m.color]),
);

// ─── Stop direction ticks (experimental) ────────────────────────────────────────
// A small tick drawn on every route polyline at the point nearest each of its stops, pointing from
// the polyline toward the stop. Drawn solid from the CENTRELINE outward; its length includes the
// selected line's half-width (MAP.stroke.tick.gap) so — sitting on top of the line — it still pokes
// `reach` past the edge toward the stop. The points (with bearing + route colour) are precomputed
// for the whole network by /api/route-ticks; here we just render them. Constants in MAP.stroke.tick.
const TICK_SOURCE = SOURCES.stopTicks;
const TICK_LAYER = LAYERS.stopTicks.symbol;
// Second tick layer: the SELECTED route's terminus caps, drawn on top of the selection highlight (the
// base TICK_LAYER is under the polylines, so the thick highlight buries them). Only its filter differs.
const TICK_TERMINUS_LAYER = LAYERS.stopTicks.terminusSelected;
// A filter that matches nothing — the terminus-on-top layer is empty until a route is selected.
const MATCH_NONE: maplibregl.FilterSpecification = [
  "in",
  ["get", "shape_id"],
  ["literal", []],
];
const TICK_IMAGE_ID = "stop-tick";
// Terminus cap image (route ends): a flat bar crossing the line, centre-anchored on the foot, so it
// reaches `reach` past each edge — like the stop-timeline terminus. It's 2× the tick length (a tick
// each way from the centreline) since the tick is one-sided from the centreline.
const CAP_IMAGE_ID = "stop-tick-cap";
// Larger variants for the selected route — both width and height scaled by SEL_SCALE (matching the
// emphasis of the thicker selected line, MAP.stroke.selected vs STROKE.route).
const TICK_SEL_IMAGE_ID = "stop-tick-sel";
const CAP_SEL_IMAGE_ID = "stop-tick-cap-sel";
const SEL_SCALE = MAP.stroke.selected / STROKE.route / 2;
const TICK_W = MAP.stroke.tick.width; // thickness along the line
const TICK_LEN = MAP.stroke.tick.gap + MAP.stroke.tick.reach; // tick length from the centreline
const CAP_LEN = 2 * TICK_LEN; // terminus cap length, centred on the line

// icon-image expression: terminus → cap, otherwise tick; the larger (width + height scaled by
// SEL_SCALE) variants when a route is selected.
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

// Filled-rectangle SDF (MapLibre alpha convention: edge → 0.5, inside → >0.5) so icon-color can tint
// each bar to the route colour. Solid over the whole image (`width` × `len`). Box signed-distance:
// outside = distance to the nearest edge, negative inside.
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

// Build the stops GeoJSON: one feature per (stop, mode), stacked at the same coordinate so each mode
// can be filtered independently. `dirs` (stop_id → "N"/"E"/"S"/"W", from /api/route-ticks) sets each
// label's placement side; absent → "S" (below), the old fixed placement, until the ticks payload loads.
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
    // Boardable stops only. location_type 1/2/3/4 are parent stations, entrances,
    // generic nodes (lifts, taxi ranks, drop-offs, park & ride, concourses) and
    // boarding areas — none are boarded, so they'd just clutter every station. (The
    // vic:rail accessibility feed, which is all of these, is already excluded from
    // the stops payload server-side — see TABLE_WHERE in app/api/util.ts.)
    if (Number(stop.locationType ?? 0) !== 0) return;
    // `modes` is authoritative (rail modes are reclassified from actual service at
    // ingest — see scripts/fix-rail-stops.ts). An explicitly-empty modes list
    // means nothing serves this stop (e.g. an unused duplicate station platform), so
    // skip it; only fall back to feed for stops that never had modes computed.
    const modes = stop.modes ?? (stop.feed ? [stop.feed] : []);
    if (modes.length === 0) return;
    for (const mode of modes) {
      features.push({
        // (stop, mode) — unique, and stable across rebuilds, so the source can be updated by DIFF: the
        // archive's stops are added and removed by name without touching the other 29,000.
        id: `${id}\u001f${mode}`,
        type: "Feature",
        // Stack stops by mode (trams on top, …) — negated rank because MapLibre
        // draws higher circle-sort-key on top. Keeps stops consistent with the
        // route lines and vehicle markers.
        properties: {
          stop_id: id,
          // Both names travel with the feature; the label layer picks (see the debugMode effect below).
          // Same rule the panel, the stop list and the search row apply — see stopDisplayName.
          name: stopDisplayName(stop),
          gtfsName: stopDisplayName(stop),
          mode,
          // Which side of the stop the label sits (opposite its route tick); "S" until ticks load.
          dir: dirs?.[id] ?? "S",
          // In a multi-platform rail station → labelled "Platform X" + the station name comes from
          // the station hull, so its own name label is suppressed (see the sync effect).
          station: stationStopIds.has(id),
          // "Platform X" label for rail platforms (empty → no label). Only rail/regional modes
          // carry platform_code; the source feed leaves many regional platforms (e.g. Southern
          // Cross) blank. Rail-replacement bus stops carry a bogus platform_code ("Replacement
          // bus"), but their mode is Replacement Bus rather than a rail one, so RAIL_MODES already
          // excludes them and they render as a normal stop, not "Platform Replacement bus".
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

  // route_id → a representative trip_id, so a vehicle we can't resolve to a specific static trip can
  // still fall back to its route's stopping pattern. Resolved server-side (see
  // types/representative.ts) — this used to score every shape in the network here, as did the selection
  // and the tram resolver, three times over the same metadata for the same answer.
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
    // THE VEHICLE'S OWN TRIP, when it resolved to one. This used to take `vehicleMeta.tripId` first —
    // the representative trip ingest picked for the SHAPE — which is a different trip from the one the
    // vehicle is running. Same stopping pattern, so the highlight looked right, but it meant selecting
    // one vehicle fetched two trips: this layer asked about the stand-in while the timeline asked about
    // the real one. A trip that is in tripShapeMap is a static trip by construction, so when there is a
    // shape there is a trip worth naming.
    (vehicleShapeId ? vehicleTripId : undefined) ??
    vehicleMeta?.tripId ??
    // The live trip id itself — an added/realtime-only "vpt" or V/Line id absent from the static feed.
    // We resolve TO it (not the route's representative trip) so a trip with no static stop_times shows
    // NO route stops, rather than substituting an approximate representative stopping pattern.
    vehicleTripId ??
    (resolvedRouteId ? routeRepTrip.get(resolvedRouteId) : undefined);
  // The selected variant's shape — an explicit trip's shape, the vehicle's shape, else the resolved
  // trip's. Direction ticks filter to this exact shape so a selected variant shows its own ticks
  // (including its terminus at its end), not the whole route's.
  const resolvedShapeId =
    trip?.shape_id ??
    vehicleShapeId ??
    (resolvedTripId ? tripShapeMap?.get(resolvedTripId) : undefined);
  // The shapes the selection highlights — mirrors useSelection, through the same predicate: a VARIANT (a
  // route/variant row, or a live vehicle running one) fans out to its whole parent-group; a clicked
  // DEPARTURE is just its own shape. The DB geometry ids of those shapes drive the tick filter, so ticks
  // match the drawn polylines exactly (reissues share a geom id → the deduped tick still matches).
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

  const token = resolvedTripId
    ? `${resolvedTripId}:${vehicle?.vehicle?.id ?? ""}`
    : null;

  const routeColor = React.useMemo(() => {
    const route =
      resolvedRouteId && routeMap ? routeMap.get(resolvedRouteId) : undefined;
    return route ? getRouteColors(route).color : null;
  }, [resolvedRouteId, routeMap]);

  // Resolve stop IDs for the selected route/vehicle by fetching the trip's stop
  // times on demand (GTFS stop_times, ordered by sequence) — no upfront map.
  const [stored, setStored] = React.useState<{
    ids: Set<string>;
    token: string;
  } | null>(null);
  React.useEffect(() => {
    if (!token || !resolvedTripId) return;
    let cancelled = false;
    getStopTimes(resolvedTripId).then((calls) => {
      if (cancelled || !calls) return; // null = fetch failed → keep current, don't hide on error
      const ids = calls
        .map((call) => call.stopId)
        .filter((id): id is string => !!id);
      // Store the result even when EMPTY: a selected trip with no static stop_times (an added/realtime
      // "vpt" or V/Line trip) resolves to an empty set, so the sync effect filters the stop layers to
      // nothing — no route stops — rather than showing a substituted or browse stop list.
      setStored({ token, ids: new Set(ids) });
    });
    return () => {
      cancelled = true;
    };
  }, [token, resolvedTripId]);

  // The info panel's TramTracker-corrected pattern for the selected tram, when it has one (see
  // setTramPattern). It supersedes the static stop_times fetched above so the map shows the stops the tram
  // is ACTUALLY serving — minus the ones TramTracker says it skips, plus any the static pattern lacks.
  // Deliberately scoped to the stop layer: the route polyline still comes from the GTFS shape, so a
  // divergence between the two stays visible on the map rather than being hidden.
  const tramPattern = useTramPattern();
  const renderIds = React.useMemo(() => {
    // The panel publishes the corrected pattern against the physical TRAM number, which for a tram
    // reached through TramTracker alone comes from the departure rather than a live marker — mirror its
    // derivation here or the map silently ignores the pattern in exactly the case that needs it most
    // (no GTFS-R trip, so the map's own fallback is the route's representative stopping pattern).
    const vehicleId =
      vehicle?.vehicle?.id ??
      departure?.vehicleRef ??
      (departure?.vehicleNo != null ? String(departure.vehicleNo) : undefined);
    if (tramPattern && vehicleId && tramPattern.token === vehicleId)
      return new Set(tramPattern.stopIds);
    if (stored && stored.token === token) return stored.ids;
    // NOTHING HAS BEEN FETCHED YET, but the answer is usually already here. /api/shapes ships every
    // shape's `stopIds` with its metadata (all 2,042 of the loaded modes', 71k ids), and the vehicle
    // poll carries meta.shapeId — so by the time a marker can be clicked, the client holds the stopping
    // pattern of the variant it is running. Rendering it now makes the stop layer react on the click
    // instead of a round-trip later, which on a phone over the VPN is the difference the user sees.
    //
    // Measured against the fetch it pre-empts: for all 96 live vehicles in a sample, the shape's
    // stopIds were identical to /api/stop-times?trip_id= — same ids, same order — including every
    // shape flagged `skips`. The server derives both from the same trips, so this is the same answer
    // early rather than an approximation.
    //
    // ONLY the vehicle's OWN shape, never a route fallback. resolvedShapeId can come from the route's
    // representative trip when the vehicle resolves to nothing (V/Line's expired trip_ids, added "vpt"
    // trips); substituting a stand-in pattern there is exactly what the fetch's empty-set case exists
    // to prevent, so those still wait and then show no stops.
    const ownShapeId = trip?.shape_id ?? vehicleShapeId;
    const known = ownShapeId ? renderMeta?.get(ownShapeId)?.stopIds : undefined;
    return known?.length ? new Set(known) : null;
  }, [
    stored,
    token,
    tramPattern,
    vehicle,
    departure,
    trip,
    vehicleShapeId,
    renderMeta,
  ]);

  // The merged stop map, read by the click handler below. Held in a ref rather than closed over, so the
  // handler always resolves against the CURRENT map — archived stops included — without the source and
  // its six layers having to be torn down and rebuilt every time that map changes identity.
  const stopMapRef = React.useRef(stopMap);
  React.useEffect(() => {
    stopMapRef.current = stopMap;
  }, [stopMap]);

  // ─── Add stops source + layers once, when the live stops arrive ──────────────
  //
  // Keyed on READINESS, not on the stop map itself. This effect removes the source in its cleanup, so
  // any dep that changes identity when the data changes tears down the whole layer stack and rebuilds
  // it — which is what `stopMap` (merged, so it changes on every archive toggle) used to do. Worse, the
  // rebuilt source came back EMPTY while the apply effect below saw no change in its own inputs and so
  // had nothing to re-send: flicking the archive on left the map holding 37 archived stops and none of
  // the 29,072 live ones. The data lives in that effect; this one only builds the plumbing.
  const stopsReady = !!liveStopMap;
  React.useEffect(() => {
    if (!map || !stopsReady) return;
    if (map.getSource(SOURCE)) return;

    // Created EMPTY: the effect below owns this source's data, live half and archived half, and runs in
    // the same commit as this one — so there is one place that decides what is in it rather than two
    // that have to agree. (It used to be seeded here as well, which meant building all 29,000 features
    // twice on startup.)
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

    // "Platform X" labels below each circle. PLATFORM shows station platforms from MAP.zoom.stopLabel
    // in (browse); SELECTED_PLATFORM shows a selected station's platforms at any zoom (no minzoom, so
    // they persist when zoomed out). allow-overlap so every platform in a station keeps its label.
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

    // Selected-stop label: same style as LABEL but always available (not tied to a route selection)
    // and rendered at any zoom (no minzoom), filtered to the currently-selected stop (effect below).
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

    // Hover → native tooltip (title) with the stop name + pointer cursor.
    // Click → select the stop. The pan/zoom to it is driven by the focus effect below (keyed on the
    // selection), NOT here: the mobile sheet swaps to the details view on selection and republishes its
    // (different) mid height, which the fit offset clears — firing the fly from a React effect lets it
    // read that settled height by the commit lifecycle instead of racing it (see the focus effect).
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
    // Every layer drawn from this source, not just the circles. SELECTED_CIRCLE because when stops are
    // toggled off a selected station's platform circles render only through it (the browse CIRCLE is
    // filtered to HIDDEN), so without it the children wouldn't be clickable at all.
    //
    // And the LABELS because a stop's name — or a station platform's "Platform 3" — is a bigger target
    // than the 12.5px circle it belongs to, sits right beside it, and names the exact thing a click would
    // select. It read as decoration: no pointer, and clicking it fell through to the route line underneath
    // (or to the empty-map handler, which DESELECTED). The label carries the same stop_id as the circle,
    // so the existing handlers work on it unchanged.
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

  // Focus a newly-selected stop: pan + zoom so it lands in the clear area the panels leave (the offset
  // mirrors where fitBounds would centre it). Driven from an effect keyed on the selected stop — not the
  // click handler — so it fires AFTER the selection's render commits: by then the mobile sheet has swapped
  // to the details view and BottomSheet's layout effect has republished its (different) mid height, so
  // getFitOffset reads the SETTLED height by React's commit lifecycle (layout effects run before this
  // passive effect) instead of racing it with a frame timer. Mirrors the vehicle's useVehicleFollow; the
  // Focus button / stop-row taps re-centre from their own handlers, where the details view is already
  // mounted and its height settled.
  //
  // Also re-runs on `sheetHalfHeight`: the header's "towards …" line (and any info chips) resolve a beat
  // after the first commit, growing the mid height. When that settles, this re-fits onto the corrected
  // offset — zeroing the small first-fit residual. `zoom` is Math.max so the re-centre never zooms out and
  // continues a still-running zoom-in.
  //
  // That correction fires exactly ONCE per selected stop. The sheet republishes its mid height for all
  // sorts of later reasons (content settling, a snap change, a poll), and re-flying on each of them is a
  // camera that takes control back at arbitrary moments — long after you've panned somewhere else. A stop
  // has no "follow" state to consult (unlike a vehicle's autoFocus: panning deliberately does NOT clear it
  // here, so the timeline keeps auto-scrolling), so bounding it to one correction is the guard available.
  //
  // The target is the selected GTFS stop, or — for one of the 20 stops TramTracker serves that the bridge
  // has no GTFS id for — TramTracker's own coordinate. Those select from search in any mode and from the
  // debug overlay, and a selection that doesn't move the map is a selection you can't find.
  const focusedStopRef = React.useRef<{
    corrected: boolean;
    target: unknown;
  } | null>(null);
  // TramTracker's coordinate first, for the same reason the panel's Focus button prefers it: the
  // selection came from that marker, and on a bridged stop the two coordinates are metres apart.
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
      // A correction has no user intent behind it — it exists to absorb the sheet's settled height. With
      // the sheet covering all but a strip of the viewport there is nothing to correct into, and the
      // offset would only shift the stop under the sheet. The original focus above still runs; this is
      // just the follow-up. See hasMapRoom.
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
  // The circle IS the tap target — map.on("click", CIRCLE) hit-tests the rendered geometry and there is
  // no wider invisible circle behind it — so 12.5px is a hard target to hit with a thumb. A finger gets
  // 16px; a mouse keeps the size the map has always been drawn around, so a desktop map is unchanged.
  //
  // Applied here rather than baked into the layers above because those are built once, and this changes
  // when the window crosses the breakpoint or the pointer does. Every value comes from one number (see
  // stopCircle), so the ring stays 1/3 of the fill and the label stays as tall as the circle.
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

  // Which of the two names a stop is labelled with. NORMALLY TramTracker's ("St Georges Rd & Miller
  // St"), which is the cleaner of the pair and what this map has always shown; in DEBUG mode the GTFS
  // one, because that is when the TramTracker circles are on screen carrying their own names, and a
  // label reading the same on both sides of a dashed link would say nothing about the bridge.
  //
  // Only tram stops have a tt_name at all, so everywhere else this is the same string either way.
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
    } else if (token) {
      // A selection is active but its stops haven't resolved yet — keep the
      // current filter rather than flashing every stop back on during the switch.
      return;
    } else if (!showStops) {
      // Stops toggled off and nothing selected → hide the browse stop markers/labels. A selected route
      // (renderIds branch above) and a selected stop/station (SELECTED_CIRCLE effect below) still show
      // their stops regardless of this toggle.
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
    token,
    stop,
    selected.station,
    showStops,
  ]);

  // ─── Selected stop / station → keep its circle(s) + platform number(s) shown at any zoom ─────
  React.useEffect(() => {
    if (!map || !map.getLayer(SELECTED_CIRCLE)) return;
    // Circles to keep rendered regardless of zoom: every platform of a selected station, or the one
    // selected stop (the base circle layer has a minzoom, so this keeps them visible).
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

  // ─── Direction ticks: add the source + symbol layer once (experimental) ──────────
  //
  // Deferred until the browser is idle, because this is the biggest payload the app fetches — 33 MB
  // decoded, 2.4 MB on the wire — and it draws tick marks. Asked for on mount it competed with the
  // routes and shapes the map cannot render at all without, and over HTTP/1.1's six connections per host
  // that is not sharing bandwidth, it is holding a connection: measured from a phone, this request's
  // body streamed for 23.6 seconds while others waited 36 seconds for a slot.
  //
  // requestIdleCallback rather than a timeout so it starts when the main thread has actually finished
  // with the initial render, and a timeout fallback for Safari, which still has no idle callback.
  // Direction ticks, COMPUTED from what is already loaded — the shapes on screen, their stops, and
  // their routes' colours. See buildRouteTicks for why this is not a fetch any more.
  //
  // Memoised on those inputs, so it re-runs when a mode is switched on or a selection's detail lands,
  // and not on a vehicle poll. The shape fields come from the merged detail where it exists and the
  // render half otherwise, so a selected variant's ticks appear with its detail.
  const tickFields = React.useMemo(() => {
    const merged = new Map<string, ShapeRender>(renderMeta ?? []);
    for (const [shapeId, detail] of shapeDetails) merged.set(shapeId, detail);
    return merged;
  }, [renderMeta, shapeDetails]);
  // Two memos, not one, and the split is the point. `tickFields` is a NEW Map on every selection (it
  // merges the lazily-filled shapeDetails over renderMeta), so this memo runs whenever anything is
  // selected — but buildRouteTicks hands back the PREVIOUS result object when none of the shapes
  // actually changed. Wrapping it in the FeatureCollection inside the same memo threw that away: the
  // wrapper was new every run, so the setData effect below re-sent all ~71k tick features to MapLibre
  // on every click. Memoising the wrapper on the result keeps the identity buildRouteTicks worked to
  // preserve, and setData only fires when the ticks have genuinely moved.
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
  // The per-stop directions ride along with the ticks payload (stopDirs). Once loaded, rebuild the
  // stops source with each feature's `dir` set; until then labels default to "S" (below), as before.
  const stopDirs = routeTicks.stopDirs;

  // Built in two halves for the same reason the route lines are: the archive has to be able to come and
  // go without the live network being rebuilt around it. The live half is memoised on the live stop map
  // and the label directions, so it changes when the feed does or when the ticks payload lands — not
  // when the archive toggle moves.
  const liveStopFeatures = React.useMemo(
    () => (liveStopMap ? buildStopFeatures(liveStopMap, stopDirs) : null),
    [liveStopMap, stopDirs],
  );
  // The archived half, built from the dropped stops ALONE. Station grouping is therefore archive-local:
  // an archived platform cannot join a live station's group here. That is true of exactly one stop in
  // the data today (Boronia's rail-replacement bay), and buildRailStations excludes rail-replacement
  // stops by rule anyway — while the reverse, letting withdrawn platforms decide how a live station is
  // labelled, would be wrong however few of them there were.
  // Apply, skipping a re-send of data the source already holds.
  const appliedStops = React.useRef<{
    live: object[] | null;
    // The source instance `live` was applied to. A re-created source is an EMPTY one, whatever was last
    // sent to the one before it, so identity is the honest test — cheaper and harder to get wrong than
    // a counter, and it cannot drift from the thing it describes.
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
          // Termini (route ends) get a flat cap crossing the line (centre anchor); every other stop
          // gets a one-sided tick reaching from the centreline toward the stop (bottom anchor). The
          // selection effect swaps in taller variants when a route is selected.
          "icon-image": tickImageExpr(false),
          // Rotate each mark to face its stop. Overlap flags keep every one (they station near stops).
          // symbol-sort-key mirrors the polylines' sortKey so, where routes share a corridor, the top
          // route's mark wins — matching the visible line colour.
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
        // Per-mark route colour, tinting the SDF (each carries its route's colour).
        paint: { "icon-color": ["get", "color"] },
      },
      // Under the polylines (bottom of the POLYLINE tier), like the direction arrows — so the line
      // covers the tick's inner half and only its reach past the edge shows.
      insertMapLayerBefore(map, ZIndexLayer.POLYLINE),
    );
    // Selected route's terminus caps, drawn ABOVE the selection highlight (below stops) so the thick
    // selected polyline doesn't bury the route's end caps. Same source/layout as TICK_LAYER, but always
    // the selected cap image and centre anchor (it only ever shows termini). Empty until a route is
    // selected — the selection effect sets its filter.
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

  // ─── Direction ticks: load the precomputed all-polyline points once available ────
  React.useEffect(() => {
    if (!map) return;
    const src = map.getSource(TICK_SOURCE) as
      maplibregl.GeoJSONSource | undefined;
    if (src) src.setData(routeTicks as unknown as GeoJSONData);
  }, [map, routeTicks]);

  // ─── Direction ticks: recolour to the mode colour for modes in the service-network view ──────────
  // Mirrors the route lines/arrows: a tick whose feed is "networked" takes the single mode colour,
  // otherwise its own route colour.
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

  // ─── Direction ticks: on/off toggle (from the filter panel). The layer's minzoom still gates the
  // zoom appearance, like the direction arrows. ──────────────────────────────────────────────────
  React.useEffect(() => {
    if (!map || !map.getLayer(TICK_LAYER)) return;
    // Ticks are a sub-toggle of stops, so the Stops master must be on — EXCEPT when a route is
    // selected, where the ticks (like that route's stops) render regardless of the Stops toggle.
    const routeSelected = !!(trip ?? vehicle);
    const vis = showTicks && (showStops || routeSelected) ? "visible" : "none";
    map.setLayoutProperty(TICK_LAYER, "visibility", vis);
    if (map.getLayer(TICK_TERMINUS_LAYER))
      map.setLayoutProperty(TICK_TERMINUS_LAYER, "visibility", vis);
  }, [map, showStops, showTicks, trip, vehicle]);

  // ─── Direction ticks: follow what the route lines render. Selected route/variant → only that exact
  // shape's ticks (its own stops + its own terminus), drawn larger. Otherwise (browse) → the main
  // shapes' ticks (a route has ~100s of overlapping variants; only the main is shown to avoid the
  // overdraw), minus hidden routes and, in Night Network, non-night routes — keyed by route_id like
  // routes-line, so toggling a route hides its ticks. The layer's MAP.zoom.tick minzoom still caps zoom.
  React.useEffect(() => {
    if (!map || !map.getLayer(TICK_LAYER)) return;
    // `token` alone is enough: the moment something is selected the ticks belong to the SELECTION,
    // and `selectedGeoms` is empty until shapeDetails resolves, so this draws none of them. That is the
    // point. Holding the browse ticks through the gap (what the old `else if (token) return` did, to
    // avoid a flash) left ~380ms of ticks for routes whose LINES had already been hidden in the same
    // frame the selection was made — ticks tracing nothing, which read as stray marks on the map rather
    // than as a layer mid-update. The stop CIRCLES still hold, deliberately: an empty stop layer is
    // worse than a stale one, and they are not tied to a line the way a tick is.
    if (renderIds || token) {
      // Match every polyline the selection draws, by GEOMETRY id (not shape_id): a variant fans out to
      // its parent-group's geometries, an individual trip (vehicle/service) is its one geometry. Matching
      // by geom (not shape_id) means a reissued shape — different shape_id, same physical path — still
      // resolves to the deduped tick that was emitted for that geometry.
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
  }, [map, renderIds, selectedGeoms, token, hiddenIds, nightMode]);

  return null;
}
