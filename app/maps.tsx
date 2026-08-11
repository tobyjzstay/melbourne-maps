// @refresh reset
"use client";

import { NIGHT_ROUTE_IDS } from "@/app/lib/night-routes";
import { StopDeparture } from "@/types/departures";
import { Direction, Route, RouteType, Shape, Stop, Trip } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { RailClusters } from "./clusters";
import { COLORS, FIT_PADDING, MAP, STROKE, VEHICLES } from "./constants";
import { Filters } from "./filters";
import { Information } from "./information";
import { StationInformation } from "./information/StationInformation";
import { LabelItem, layoutLabels } from "./lib/label-layout";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MODES } from "./lib/modes";
import { RailCategory } from "./lib/rail";
import {
  buildRouteCorridors,
  LABEL_ICON_PREFIX,
  LabelSpec,
  MAX_LABEL_SLOTS,
} from "./lib/route-labels";
import { computeMainShapeIds, VariantKind } from "./lib/variants";
import { Navigation } from "./navigation";
import { RailNetwork } from "./railnetwork";
import { BOX, calculateFontSize, getRouteCode } from "./route-icon";
import { Stops } from "./stops";
import { TrackLayout } from "./tracklayout";
import { shapeBounds } from "./lib/geo";
import { getRouteColors } from "./lib/routes";
import { routeZOrder, ZIndexLayer } from "./lib/z-index";
import {
  getMainShapes,
  getMarData,
  getRouteMap,
  getShapeById,
  getShapesByIds,
  getSrlData,
  getStopMap,
  getTramStopNames,
  getTripsByIds,
  ShapeMeta,
} from "./util";
import { Vehicles } from "./vehicles";
const CENTER = MAP.center;
const ZOOM: number = MAP.zoom.default;
const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;

// Extract the filter type from the setFilter signature.
type FilterExpr = Parameters<maplibregl.Map["setFilter"]>[1];

export type Selected = {
  stop?: Stop;
  trip?: Trip;
  vehicle?: transit_realtime.IVehiclePosition;
  // A TramTracker departure-board row whose tram isn't on the map (no live vehicle,
  // no GTFS trip). Selecting it shows what TramTracker gives us — route, destination,
  // and fleet info from the physical tram number — instead of doing nothing.
  departure?: StopDeparture;
  // A rail-station cluster (all platforms of one parent_station) selected by clicking the shaded
  // cluster hull — shows a merged departures board across every platform. See app/clusters.tsx.
  station?: { id: string; name: string; stopIds: string[]; stops: Stop[] };
};

export const SelectedContext = React.createContext<{
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
}>(Object.create(null));

export const MapContext = React.createContext<{
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  tripShapeMap: Map<string, string> | null;
  stopMap: Map<string, Stop> | null;
  // Live vehicles, keyed by vehicle id (values carry trip.tripId) — lets the stop
  // departures board jump to the vehicle running a listed service.
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  // Future-line phase route_id → its stop_ids in order (SRL/MAR have no GTFS
  // stop_times, so the stops layer uses this to highlight a variant's stations).
  futureStopsByRoute: Map<string, string[]>;
  hiddenIds: Set<string>;
  getVisibility: (id: string) => boolean;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  showTracks: boolean;
  setShowTracks: React.Dispatch<React.SetStateAction<boolean>>;
  railNetwork: RailCategory | null;
  setRailNetwork: React.Dispatch<React.SetStateAction<RailCategory | null>>;
  // Master toggle for all live vehicle markers.
  showVehicles: boolean;
  setShowVehicles: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleId: boolean;
  setShowVehicleId: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleLabel: boolean;
  setShowVehicleLabel: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleType: boolean;
  setShowVehicleType: React.Dispatch<React.SetStateAction<boolean>>;
  // The per-marker "last updated" (age) badge.
  showVehicleUpdated: boolean;
  setShowVehicleUpdated: React.Dispatch<React.SetStateAction<boolean>>;
  // Debug mode (development only): overlays the selected shape's numbered vertices
  // on the map and shows raw ID fields in the information panel.
  debugMode: boolean;
  setDebugMode: React.Dispatch<React.SetStateAction<boolean>>;
  // Combined route-code labels along the polylines.
  showRouteLabels: boolean;
  setShowRouteLabels: React.Dispatch<React.SetStateAction<boolean>>;
  // One-way direction arrows along the route lines (PTV MSG p.175).
  showArrows: boolean;
  setShowArrows: React.Dispatch<React.SetStateAction<boolean>>;
  // Stop-direction ticks on the route lines (PTV MSG p.165), incl. terminus caps.
  showTicks: boolean;
  setShowTicks: React.Dispatch<React.SetStateAction<boolean>>;
  // Current map zoom (updated when a zoom settles) — lets the panel disable toggles for layers that
  // aren't visible at this zoom (e.g. labels below MAP.zoom.label, arrows below MAP.zoom.arrow).
  zoom: number;
  liveShapeIds: Set<string>;
  // shape_id → variant role (main/depot/other), for suffixing route icons
  variantKinds: Map<string, VariantKind>;
  // shape_ids that count as their route's main (busiest pattern per direction + overrides) — the
  // single source of truth for the icon suffix, shared by the filter and every single-shape icon.
  mainShapeIds: Set<string>;
  // Modes whose whole network is drawn as a single-colour overlay.
  networkModes: Set<string>;
  setNetworkModes: React.Dispatch<React.SetStateAction<Set<string>>>;
  // Night Network view: show only night routes, all drawn in the night colour.
  nightMode: boolean;
  setNightMode: React.Dispatch<React.SetStateAction<boolean>>;
  // Feeds with ≥1 visible route (derived from hiddenIds) — gates stop/vehicle
  // visibility by mode.
  activeFeeds: Set<string>;
}>(Object.create(null));

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, maplibregl.Marker[]>
> | null>(null);

// Mode (feed) → single overlay colour, for the "service network" view. Keyed by
// string (not Feed) — lookups come from runtime feed tags (route.feed, route_type
// strings) whose values are feeds but whose static type is string.
const MODE_COLORS = new Map<string, string>(
  MODES.map((m) => [m.feed, m.color]),
);

// Routes drawn as a PTV "double line" (Master Style Guide 4.0, Mapping p.166) — a coloured line
// with a white centre stripe, marking a different service type within a mode: the diesel Stony
// Point shuttle and the special-event Flemington Racecourse line. A white centre line
// (routes-line-double) of 1/3 x is drawn over the full-width coloured line for just these ids.
const DOUBLE_LINE_ROUTE_IDS = new Set<string>([
  "aus:vic:vic-02-STY:",
  "aus:vic:vic-02-RCE:",
]);

// Repeating tile for the p.168 hatch — a transparent image with 45° white marks, tiled along a
// route line by line-pattern. Transparent background makes it colour-independent (the coloured base
// line shows through the gaps), and line-pattern scales the tile height to the line width, so the
// geometry holds on any line (base x, selected 2x). The marks span the FULL width; the two coloured
// edge lines drawn on top (routes-line-hatch-edge) then cap them to the centre third, so no ragged
// ends show. Each mark is a 45° band 1/3 x wide along the line with a 1/3 x gap → repeat 2/3 x.
// Horizontal wrap copies keep it seamless across edges.
function buildHatchImage(): ImageData {
  const H = 48; // maps to the line width (x); marks span the full height
  const mark = H * MAP.stroke.hatch.mark; // mark footprint along the line = 1/3 x
  const gap = H * MAP.stroke.hatch.gap; // colored gap between marks = 1/3 x
  const W = Math.round(mark + gap); // repeat = mark + gap = 2/3 x
  const lean = H; // 45°: the mark leans one full height across its rise
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  for (let dx = -W; dx <= W + H; dx += W) {
    ctx.beginPath();
    ctx.moveTo(dx, H); // bottom-left
    ctx.lineTo(dx + mark, H); // bottom-right
    ctx.lineTo(dx + mark - lean, 0); // top-right (leaned the other way → 45°)
    ctx.lineTo(dx - lean, 0); // top-left
    ctx.closePath();
    ctx.fill();
  }
  return ctx.getImageData(0, 0, W, H);
}

// Mode (feed) → stacking rank (its index in MODES). Route lines stack by mode
// first (trams on top … through to interstate), matching the marker/stop order,
// then by route within a mode. Using MODES here — rather than routeZOrder alone —
// is what lets the synthetic SRL routes (absent from the RouteId enum) slot into
// their mode position (above buses, below regional rail) instead of the bottom.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));
const MODE_RANK_SCALE = 100000; // > any within-mode routeZOrder, so mode dominates

// [lon, lat] path per shape geometry, cached by reference. Shapes arrive already
// ordered by shape_pt_sequence, so this just avoids re-allocating the coordinate
// array every time the routes source is rebuilt (e.g. on each selection).
const lineCoordsCache = new WeakMap<Shape[], [number, number][]>();
function lineCoords(shapes: Shape[]): [number, number][] {
  let c = lineCoordsCache.get(shapes);
  if (!c) {
    c = shapes.map((s) => [s.shape_pt_lon, s.shape_pt_lat] as [number, number]);
    lineCoordsCache.set(shapes, c);
  }
  return c;
}

// Build the GeoJSON for all route lines. One line feature per unique (route,
// geometry) pair — deduplicated via the shared array reference that the server
// sends in compact dedup format.
function buildRoutesGeoJSON(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
): { type: "FeatureCollection"; features: object[] } {
  // Dedup: skip shape_ids whose route already has this geometry.
  const seenRouteGeom = new Map<string, Set<Shape[]>>();

  const features: object[] = [];
  for (const [shapeId, shapes] of shapesMap) {
    const meta = shapeMetaMap.get(shapeId);
    if (!meta) continue;
    const route = routeMap.get(meta.route_id);
    if (!route) continue;

    let seen = seenRouteGeom.get(meta.route_id);
    if (!seen) {
      seen = new Set();
      seenRouteGeom.set(meta.route_id, seen);
    }
    if (seen.has(shapes)) continue;
    seen.add(shapes);

    const { polylineColor } = getRouteColors(route);
    const isMain = meta.kind === "main";
    const feed = route.feed ?? String(route.route_type);

    const coords = lineCoords(shapes);

    if (coords.length < 2) continue;

    const sortKey = -(
      (MODE_RANK.get(feed) ?? MODES.length) * MODE_RANK_SCALE +
      routeZOrder(meta.route_id)
    );
    const props = {
      shape_id: shapeId,
      route_id: meta.route_id,
      route_type: route.route_type,
      feed,
      color: polylineColor,
      is_main: isMain,
    };

    features.push({
      type: "Feature",
      // Stack lines by mode first (matching the markers/stops), then by route
      // within the mode. MapLibre draws higher line-sort-key on top, so negate.
      properties: { ...props, trip_id: meta.trip_id, sortKey },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  return { type: "FeatureCollection", features };
}

// Collect one corridor-detection input per rendered main line (deduped by route + geometry).
// Colour-independent (just id + geometry), so the corridor pass can be cached across recolours.
function collectCorridorInput(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
): { routeId: string; coords: [number, number][] }[] {
  const seen = new Map<string, Set<Shape[]>>();
  const out: { routeId: string; coords: [number, number][] }[] = [];
  for (const [shapeId, shapes] of shapesMap) {
    const meta = shapeMetaMap.get(shapeId);
    if (!meta || meta.kind !== "main") continue;
    if (!routeMap.has(meta.route_id)) continue;
    let s = seen.get(meta.route_id);
    if (!s) seen.set(meta.route_id, (s = new Set()));
    if (s.has(shapes)) continue;
    s.add(shapes);
    const coords = lineCoords(shapes);
    if (coords.length < 2) continue;
    out.push({ routeId: meta.route_id, coords });
  }
  return out;
}

// Inverted route-code label image: a row of small boxes, one per route, box filled with the
// route colour and the code drawn in its text colour. Height = the selected-line stroke.
const LABEL_PR = 2;
// How far apart the combined code labels repeat along a line (px). Larger = fewer labels.
const LABEL_SPACING = 500;
function makeLabelImage(specs: LabelSpec[]): ImageData {
  const H = MAP.stroke.routeIdentifier;
  // Each box keeps the route icon's fixed BOX aspect ratio; the code text scales to fit it via
  // the icon's own calculateFontSize (long codes shrink) — so boxes read like mini route icons.
  const scale = H / BOX.height;
  const boxW = BOX.width * scale;
  const gap = 1; // transparent spacing between adjacent boxes
  const totalW = Math.max(
    1,
    specs.length * boxW + Math.max(0, specs.length - 1) * gap,
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(totalW * LABEL_PR);
  canvas.height = Math.round(H * LABEL_PR);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(LABEL_PR, LABEL_PR);
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  let x = 0;
  for (const s of specs) {
    ctx.fillStyle = s.bg;
    ctx.fillRect(x, 0, boxW, H);
    ctx.fillStyle = s.text;
    ctx.font = `${calculateFontSize(s.code || "", scale) + 2}px "NetworkSans", sans-serif`;
    ctx.fillText(s.code || "", x + boxW / 2, H / 2 + 0.5);
    x += boxW + gap;
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

const EMPTY_GEOJSON = { type: "FeatureCollection" as const, features: [] };

// Liberty omits fills for landuse class="park" and class="grass" (urban parks like
// Flagstaff Gardens). Inject them beneath the building layer so they render.
const INJECTED_LANDUSE_LAYERS: { id: string; filter: unknown }[] = [
  { id: "landuse_park", filter: ["==", ["get", "class"], "park"] },
  { id: "landuse_grass", filter: ["==", ["get", "class"], "grass"] },
];

// PTV Mapping Base Palette 2.0.31 → Liberty layer IDs.
// [layer-id, paint-property, COLORS.map key]
const PTV_STYLE_OVERRIDES: [string, string, keyof typeof COLORS.map][] = [
  // Land base (everything composites over this)
  ["background", "background-color", "noAccess"],
  // Water
  ["water", "fill-color", "water1"],
  ["waterway_tunnel", "line-color", "water2"],
  ["waterway_river", "line-color", "water2"],
  ["waterway_other", "line-color", "water2"],
  // Open land — light → dark
  ["park", "fill-color", "openLand1"],
  ["park_outline", "line-color", "openLand2"],
  ["landcover_grass", "fill-color", "openLand1"],
  ["landuse_park", "fill-color", "openLand1"], // injected
  ["landuse_grass", "fill-color", "openLand1"], // injected
  ["landuse_pitch", "fill-color", "openLand2"],
  ["landuse_track", "fill-color", "openLand2"],
  ["landcover_wood", "fill-color", "openLand3"],
  // No-access / built environment
  ["landuse_residential", "fill-color", "noAccess"],
  ["landuse_cemetery", "fill-color", "noAccess"],
  ["landuse_hospital", "fill-color", "noAccess"],
  ["landuse_school", "fill-color", "noAccess"],
  ["building", "fill-color", "building"],
];

// Liberty uses low fill-opacity on these layers so they composite over each other.
// We replace the colors outright, so reset opacity to 1.
const OPACITY_RESETS = ["park", "landcover_grass", "landcover_wood"];

// Place / road labels, mapped to the PTV geographic typography (Master Style Guide p.174): each
// Liberty label layer → its PTV category, giving the text size (a multiple of the universal measure
// Y, via MAP.text), colour, and case. All text is Network Grey with no halo (Liberty ships
// black/#666 haloed labels tuned for its warm base), except State (75% tint) and street names (40% tint).
// State is uppercase; suburbs/streets keep the source's Sentence case. Liberty has no "suburb"
// place class — suburbs fall under label_other (everything not city/town/village/state/country) —
// so every city/town/village/other place label takes the Suburb style. POIs are hidden (see
// HIDDEN_LAYERS), so p.174's Places-of-interest style isn't applied.
const TEXT_LABELS: {
  id: string;
  size: number;
  color: string;
  transform: "uppercase" | "none";
}[] = [
  {
    id: "label_state",
    size: MAP.text.state,
    color: COLORS.map.textState,
    transform: "uppercase",
  },
  {
    id: "label_city_capital",
    size: MAP.text.suburb,
    color: COLORS.map.text,
    transform: "none",
  },
  {
    id: "label_city",
    size: MAP.text.suburb,
    color: COLORS.map.text,
    transform: "none",
  },
  {
    id: "label_town",
    size: MAP.text.suburb,
    color: COLORS.map.text,
    transform: "none",
  },
  {
    id: "label_village",
    size: MAP.text.suburb,
    color: COLORS.map.text,
    transform: "none",
  },
  {
    id: "label_other",
    size: MAP.text.suburb,
    color: COLORS.map.text,
    transform: "none",
  },
  {
    id: "highway-name-major",
    size: MAP.text.street,
    color: COLORS.map.textStreet,
    transform: "none",
  },
  {
    id: "highway-name-minor",
    size: MAP.text.street,
    color: COLORS.map.textStreet,
    transform: "none",
  },
  {
    id: "highway-name-path",
    size: MAP.text.street,
    color: COLORS.map.textStreet,
    transform: "none",
  },
];

// Layers hidden outright: all POIs (shops, amenities, transit, parking, airports —
// the map focuses on the transit network the app draws itself) and the road route-
// number shields (e.g. "A60", "M1"). Place/road/water names stay.
const HIDDEN_LAYERS = [
  "poi_r1",
  "poi_r7",
  "poi_r20",
  "poi_transit",
  "airport",
  "highway-shield-non-us",
  "highway-shield-us-interstate",
  "road_shield_us",
];

// PTV geographic road stroke weight (px) for a Liberty road-line id, by class (Master Style Guide:
// freeway > major > minor > local). Links/ramps and all the small classes (minor/street/service/
// track/path) render at the local weight. Matched by substring so it tracks Liberty's sub-layers.
function roadClassWidth(id: string): number {
  if (/_link/.test(id)) return MAP.stroke.road.local; // motorway/other ramps ride at local weight
  if (/motorway/.test(id)) return MAP.stroke.road.freeway;
  if (/(trunk|primary)/.test(id)) return MAP.stroke.road.major;
  if (/(secondary|tertiary)/.test(id)) return MAP.stroke.road.minor;
  return MAP.stroke.road.local;
}

// A pavement casing shows this many px beyond the white road fill on each side, so the road reads
// as a flat white ribbon with a thin pavement edge (rather than Liberty's zoom-scaled casing).
const ROAD_CASING_EDGE = 1;

// Restyle Liberty's road/rail/tunnel/bridge lines to the PTV geographic base:
// • Car roads — Liberty colours them by class (motorways orange, primaries yellow) with orange
//   casings. PTV draws flat white ribbons, so recolour each fill to `road` and its casing to
//   `pavement`, and size both by PTV class weight (fill = weight, casing = weight + edge).
// • Rail — the solid rail line takes the PTV train weight; the "hatching" (railway ties) becomes
//   the PTV train dashed device. Colour is left to Liberty's grey — the PTV transit network is
//   drawn by our own overlays on top.
// Matched by id pattern so this stays correct as Liberty adds/renames its many sub-layers.
function applyRoadStyle(m: maplibregl.Map) {
  for (const layer of m.getStyle().layers) {
    if (layer.type !== "line") continue;
    const id = layer.id;
    if (!/^(road|bridge|tunnel)_/.test(id)) continue;
    if (/hatching/.test(id)) {
      // Railway ties: short thick dashes over the rail line (PTV train dashed device). dasharray
      // units are line-widths, so divide by the line width to keep the dash/gap ratio at any scale.
      const { line, dash, gap } = MAP.stroke.train.dashed;
      m.setPaintProperty(id, "line-width", line);
      m.setPaintProperty(id, "line-dasharray", [dash / line, gap / line]);
      continue;
    }
    if (/rail/.test(id)) {
      m.setPaintProperty(id, "line-width", MAP.stroke.train.solid);
      continue;
    }
    const isCasing = id.endsWith("_casing");
    const width = roadClassWidth(id);
    m.setPaintProperty(
      id,
      "line-color",
      isCasing ? COLORS.map.pavement : COLORS.map.road,
    );
    m.setPaintProperty(
      id,
      "line-width",
      isCasing ? width + 2 * ROAD_CASING_EDGE : width,
    );
    // Liberty draws pedestrian footpaths ("pavements") as a dashed line, which reads
    // as dotted against the flat pavement base — make them solid.
    if (/path_pedestrian/.test(id) && !isCasing)
      m.setPaintProperty(id, "line-dasharray", [1, 0]);
  }
}

// PTV "Swamp" fill: a staggered grid of open-land green dots on a light-green base,
// generated as a small tileable raster and applied to the landcover_wetland layer
// (e.g. Skeleton Creek), replacing Liberty's wetland_bg_11 grass-icon fill-pattern.
const SWAMP_IMAGE_ID = "ptv-swamp";
function makeSwampPattern(): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const size = 16; // @pixelRatio 2 → an 8px tile → a fine, even dot grid when repeated
  const base = [215, 247, 176]; // openLand1 #d7f7b0
  const dot = [148, 235, 124]; // openLand3 #94eb7c
  const r = 2.3;
  const centers: [number, number][] = [
    [4, 4],
    [12, 12],
  ]; // staggered so the repeat reads as a regular dot field
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const isDot = centers.some(
        ([cx, cy]) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r,
      );
      const c = isDot ? dot : base;
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

// Signed distance from point p to the segment a→b (used to build the arrow SDF below).
function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// One-way route-line direction arrow (PTV MSG p.175). A right-pointing (+x) triangle: full-height
// base at the left, tip at the right-centre. MapLibre's line placement rotates it so +x runs along
// the line's travel direction, so the tip points the way the route travels. Rasterised @pixelRatio 2
// at the base (MAP.stroke.arrow) size — icon-size 1 draws it at that size (inner arrow), icon-size
// scale grows it for the outer arrow. Emitted as an SDF (distance in the alpha channel, edge at
// 0.5) so the arrow layers can tint it per-route via icon-color; RGB is ignored by SDF rendering.
const ARROW_IMAGE_ID = "route-arrow";
// Internal supersample: device px per base px. Cancelled by a matching pixelRatio in addImage, so
// the SDF gets enough source resolution for a usable distance gradient (at the raw base size it is
// too shallow and MapLibre renders only a faint core) WITHOUT changing the image's logical size —
// which stays the base arrow, keeping icon-size a plain multiplier of it.
const ARROW_SS = 8;
function makeArrowImage(): { width: number; height: number; data: Uint8Array } {
  const w = Math.max(1, Math.round(MAP.stroke.arrow.width * ARROW_SS));
  const h = Math.max(1, Math.round(MAP.stroke.arrow.height * ARROW_SS));
  const radius = ARROW_SS / 2; // SDF spread (device px) — narrow relative to the supersampled image, so edges stay crisp
  // Triangle vertices: base corners at the left, tip at the right-centre.
  const ax = 0;
  const ay = 0;
  const bx = 0;
  const by = h;
  const cx = w;
  const cy = h / 2;
  const sign = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ) => (x0 - x2) * (y1 - y2) - (x1 - x2) * (y0 - y2);
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      // Unsigned distance to the triangle boundary, signed negative when inside (all edge
      // cross-products share a sign for a point inside a triangle).
      const dist = Math.min(
        segmentDistance(px, py, ax, ay, bx, by),
        segmentDistance(px, py, bx, by, cx, cy),
        segmentDistance(px, py, cx, cy, ax, ay),
      );
      const d1 = sign(px, py, ax, ay, bx, by);
      const d2 = sign(px, py, bx, by, cx, cy);
      const d3 = sign(px, py, cx, cy, ax, ay);
      const inside = !(
        (d1 < 0 || d2 < 0 || d3 < 0) &&
        (d1 > 0 || d2 > 0 || d3 > 0)
      );
      const signed = inside ? -dist : dist;
      // MapLibre SDF encoding: edge (signed 0) → 0.5; inside → >0.5. Store in alpha.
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

// One-way direction-arrow variants (PTV MSG p.175), keyed by name. The shared SDF's logical size is
// the base arrow (height = STROKE.route, width = 1.5×), so `size` (icon-size) is a plain multiplier
// of it. Both use the selected-scale multiplier (selected/route = 2), so both render at the selected
// polyline height (2 × route):
//  • inner — white arrow, on the selected route at all zooms.
//  • outer — route-coloured arrow, on any polyline from MAP.zoom.arrow in.
const ARROW_VARIANTS = {
  outer: {
    minzoom: MAP.zoom.arrow,
    maxzoom: undefined,
    size: MAP.stroke.selected / STROKE.route,
    color: [
      "get",
      "color",
    ] as maplibregl.DataDrivenPropertyValueSpecification<string>,
  },
  inner: {
    minzoom: undefined,
    maxzoom: undefined,
    size: MAP.stroke.selected / STROKE.route - 0.5,
    color:
      COLORS.white as maplibregl.DataDrivenPropertyValueSpecification<string>,
  },
} as const;

// Adds direction-arrow layers for a route source, in the polyline z-tier via `before` so they
// respect the ZIndexLayer order (below stops/labels). Line placement + the feature's travel-order
// coordinates point each arrow the way the route runs. `sortByKey` orders arrows by the same sortKey
// as the lines (higher on top) so, where routes share a corridor, the top route's arrow wins —
// matching the visible line colour instead of an arbitrary overlapping route's.
function addRouteArrows(
  m: maplibregl.Map,
  source: string,
  before: string | undefined,
  opts: {
    variants: ReadonlyArray<keyof typeof ARROW_VARIANTS>;
    filter?: FilterExpr;
    sortByKey?: boolean;
  },
) {
  for (const name of opts.variants) {
    const v = ARROW_VARIANTS[name];
    const layout: NonNullable<maplibregl.SymbolLayerSpecification["layout"]> = {
      "symbol-placement": "line",
      "icon-image": ARROW_IMAGE_ID,
      "icon-rotation-alignment": "map",
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "icon-size": v.size,
    };
    if (opts.sortByKey) layout["symbol-sort-key"] = ["get", "sortKey"];
    const layer: maplibregl.SymbolLayerSpecification = {
      id: `${source}-arrow-${name}`,
      type: "symbol",
      source,
      minzoom: v.minzoom,
      layout,
      paint: { "icon-color": v.color },
    };
    if (v.maxzoom !== undefined) layer.maxzoom = v.maxzoom;
    if (opts.filter) layer.filter = opts.filter;
    m.addLayer(layer, before);
  }
}

function applyPTVBaseStyle(m: maplibregl.Map) {
  for (const { id, filter } of INJECTED_LANDUSE_LAYERS) {
    if (!m.getLayer(id)) {
      m.addLayer(
        {
          id,
          type: "fill",
          source: "openmaptiles",
          "source-layer": "landuse",
          filter,
        } as maplibregl.AddLayerObject,
        "building",
      );
    }
  }
  const layerIds = new Set(m.getStyle().layers.map((l) => l.id));
  for (const [id, prop, key] of PTV_STYLE_OVERRIDES) {
    if (layerIds.has(id)) m.setPaintProperty(id, prop, COLORS.map[key]);
  }
  for (const id of OPACITY_RESETS) {
    if (layerIds.has(id)) m.setPaintProperty(id, "fill-opacity", 1);
  }
  // Waterways → PTV stream weight (colour comes from PTV_STYLE_OVERRIDES above).
  for (const id of ["waterway_tunnel", "waterway_river", "waterway_other"]) {
    if (layerIds.has(id))
      m.setPaintProperty(id, "line-width", MAP.stroke.stream);
  }
  applyRoadStyle(m);
  for (const { id, size, color, transform } of TEXT_LABELS) {
    if (!layerIds.has(id)) continue;
    m.setPaintProperty(id, "text-color", color);
    // No halo — Liberty adds a white halo; zero its width so the label reads as plain text.
    m.setPaintProperty(id, "text-halo-width", 0);
    m.setLayoutProperty(id, "text-size", size);
    m.setLayoutProperty(id, "text-transform", transform);
  }
  for (const id of HIDDEN_LAYERS) {
    if (layerIds.has(id)) m.setLayoutProperty(id, "visibility", "none");
  }
  // Map labels → NetworkSans (locally-hosted SDF glyphs). Point the glyph source at
  // our PBFs and switch every text layer's font stack; layers our app adds later set
  // [MAP.font] directly (e.g. the stop labels in stops.tsx). Also zero text-letter-spacing on every
  // base label: Liberty bakes 0.1–0.2em tracking into several (place names, water names, …) tuned
  // for its Noto stack, which reads too loose under NetworkSans — reset all to its natural spacing.
  m.setGlyphs(MAP.glyphsUrl);
  for (const layer of m.getStyle().layers) {
    if (layer.type !== "symbol") continue;
    m.setLayoutProperty(layer.id, "text-font", [MAP.font]);
    m.setLayoutProperty(layer.id, "text-letter-spacing", 0);
  }
  // Wetlands/swamps → PTV "Swamp" striped fill (replacing Liberty's grass icons).
  if (!m.hasImage(SWAMP_IMAGE_ID))
    m.addImage(SWAMP_IMAGE_ID, makeSwampPattern(), { pixelRatio: 2 });
  if (layerIds.has("landcover_wetland")) {
    m.setPaintProperty("landcover_wetland", "fill-pattern", SWAMP_IMAGE_ID);
    m.setPaintProperty("landcover_wetland", "fill-opacity", 1);
  }
}

function Maps() {
  const mapContainer = React.useRef<HTMLDivElement>(null);
  const [map, setMap] = React.useState<maplibregl.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({});
  const [showTracks, setShowTracks] = React.useState(false);
  const [railNetwork, setRailNetwork] = React.useState<RailCategory | null>(
    null,
  );
  const [showVehicles, setShowVehicles] = React.useState(true);
  const [showVehicleId, setShowVehicleId] = React.useState(false);
  const [showVehicleLabel, setShowVehicleLabel] = React.useState(false);
  const [showVehicleType, setShowVehicleType] = React.useState(true);
  const [showVehicleUpdated, setShowVehicleUpdated] = React.useState(true);
  const [debugMode, setDebugMode] = React.useState(false);
  // Combined route-code labels along the polylines — on by default.
  const [showRouteLabels, setShowRouteLabels] = React.useState(true);
  // One-way direction arrows along the route lines — on by default.
  const [showArrows, setShowArrows] = React.useState(true);
  // Stop-direction ticks on the route lines — on by default.
  const [showTicks, setShowTicks] = React.useState(true);
  // Current map zoom, tracked so the filter panel can disable toggles for layers hidden at this zoom.
  const [zoom, setZoom] = React.useState(ZOOM);
  // Modes shown as a single-colour "service network" overlay rather than individual
  // coloured lines. None by default — every mode renders per-route.
  const [networkModes, setNetworkModes] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [nightMode, setNightMode] = React.useState(false);

  // Initialise MapLibre once the container div is mounted.
  React.useEffect(() => {
    if (!mapContainer.current) return;
    const m = new maplibregl.Map({
      container: mapContainer.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: [CENTER.lng, CENTER.lat],
      zoom: ZOOM,
    });
    m.on("error", (e) => console.error("[maplibre]", e.error));
    m.on("load", () => {
      applyPTVBaseStyle(m);

      // Liberty ships its own "building-3d" extrusion — remove it so ours is the
      // only one (we control the colour and opacity via COLORS.map).
      if (m.getLayer("building-3d")) m.removeLayer("building-3d");

      // 3D buildings — inserted before the first symbol layer so place/road
      // labels from the base style remain above the extrusions.
      const firstSymbolId = m
        .getStyle()
        .layers.find((l) => l.type === "symbol")?.id;
      m.addLayer(
        {
          id: "3d-buildings",
          source: "openmaptiles",
          "source-layer": "building",
          type: "fill-extrusion",
          minzoom: 14,
          paint: {
            "fill-extrusion-color": COLORS.map.building,
            "fill-extrusion-height": ["get", "render_height"],
            "fill-extrusion-base": ["get", "render_min_height"],
            "fill-extrusion-opacity": 0.7,
          },
        },
        firstSymbolId,
      );

      // Hatch tile for alternative-service (non-main tram) lines — see routes-line-hatch below.
      if (!m.hasImage("route-hatch"))
        m.addImage("route-hatch", buildHatchImage());
      // Routes source — data is populated once GTFS loads.
      m.addSource("routes", { type: "geojson", data: EMPTY_GEOJSON });
      // Main route lines; visibility is controlled via setFilter.
      m.addLayer(
        {
          id: "routes-line",
          type: "line",
          source: "routes",
          // "square" = flat, squared-off termini (London Underground / tram-map style).
          layout: {
            "line-join": "round",
            "line-cap": "square",
            "line-sort-key": ["get", "sortKey"],
          },
          paint: {
            "line-color": ["get", "color"],
            "line-width": STROKE.route,
          },
          filter: ["==", ["get", "is_main"], true],
        },
        insertMapLayerBefore(m, ZIndexLayer.POLYLINE),
      );
      // Hatched alternative services (PTV MSG p.168): tram routes that aren't the main route are
      // drawn as a solid coloured line (routes-line, whose filter is widened to include them) with
      // angled white hatch marks spanning the full width — the "route-hatch" line-pattern overlaid
      // on top. The pattern's transparent gaps let the coloured base show through, and its height
      // scales to the line width. Added before routes-line-double so the white centre sits on top of
      // the marks. Filter set in the effect.
      m.addLayer(
        {
          id: "routes-line-hatch",
          type: "line",
          source: "routes",
          layout: { "line-join": "round", "line-cap": "butt" },
          paint: {
            "line-width": STROKE.route,
            "line-pattern": "route-hatch",
          },
          filter: [
            "all",
            ["==", ["get", "is_main"], false],
            ["==", ["get", "route_type"], RouteType.Tram],
          ],
        },
        insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
      );
      // Double-line white centre (PTV MSG p.166): a white centre line of 1/3 x over the coloured
      // line — coloured/white/coloured thirds. Marks a different service type within a mode (Stony
      // Point, Flemington Racecourse). Filter set in the effect.
      m.addLayer(
        {
          id: "routes-line-double",
          type: "line",
          source: "routes",
          layout: { "line-join": "round", "line-cap": "square" },
          paint: {
            "line-color": COLORS.white,
            "line-width": MAP.stroke.double.centreLine,
          },
          filter: [
            "in",
            ["get", "route_id"],
            ["literal", [...DOUBLE_LINE_ROUTE_IDS]],
          ],
        },
        insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
      );
      // Coloured edge lines for the hatched non-main tram lines (PTV MSG p.168): the hatch is laid
      // down full-width first, then two route-coloured lines — each 1/3 x, offset into the top and
      // bottom thirds — are drawn over it. That leaves the hatch showing only in the centre third
      // and caps the full-width marks with solid colour, so no ragged ends. Filters set in the
      // effect. Two layers because line-offset is single-sided.
      for (const side of [-1, 1] as const) {
        m.addLayer(
          {
            id: `routes-line-hatch-edge-${side < 0 ? "a" : "b"}`,
            type: "line",
            source: "routes",
            layout: { "line-join": "round", "line-cap": "square" },
            paint: {
              "line-color": ["get", "color"],
              "line-width": MAP.stroke.double.colourLine,
              "line-offset": side * MAP.stroke.double.colourLine,
            },
            filter: [
              "all",
              ["==", ["get", "is_main"], false],
              ["==", ["get", "route_type"], RouteType.Tram],
            ],
          },
          insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
        );
      }
      // One-way route line (PTV MSG p.175): the route-coloured direction arrow along every route
      // line, from MAP.zoom.arrow. (The white inner arrow is selected-route only.) Inserted at the
      // BOTTOM of the POLYLINE tier so it renders UNDER the route lines — the arrow only shows where
      // it's wider than the line (poking out beneath it), and never covers another route's line on a
      // shared corridor. Visibility filter mirrors routes-line, set in the filter effect. sortByKey
      // keeps the arrow stacking consistent with the lines.
      if (!m.hasImage(ARROW_IMAGE_ID))
        m.addImage(ARROW_IMAGE_ID, makeArrowImage(), {
          pixelRatio: ARROW_SS,
          sdf: true,
        });
      addRouteArrows(
        m,
        "routes",
        insertMapLayerBefore(m, ZIndexLayer.POLYLINE),
        {
          variants: ["outer"],
          filter: ["==", ["get", "is_main"], true],
          sortByKey: true,
        },
      );
      // Selected route highlight, drawn above regular lines. It has its own source
      // (not "routes") so it can draw *any* selected shape — including the variant
      // shapes vehicles run on, which have no shape metadata and so never become
      // features in the routes source. Populated on selection.
      m.addSource("selected-route", { type: "geojson", data: EMPTY_GEOJSON });
      m.addLayer(
        {
          id: "selected-route",
          type: "line",
          source: "selected-route",
          layout: { "line-join": "round", "line-cap": "square" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": MAP.stroke.selected,
          },
        },
        insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
      );
      // Hatch overlay for a selected non-main tram variant (an alternative service). Same
      // "route-hatch" line-pattern as routes-line-hatch, but at the selected line-width
      // (`selected` = 2x) — the pattern's height scales with it, so the marks match p.168 at 2x.
      // Drawn above selected-route; only the feature carrying `hatched: true` shows it.
      m.addLayer(
        {
          id: "selected-route-hatch",
          type: "line",
          source: "selected-route",
          layout: { "line-join": "round", "line-cap": "butt" },
          paint: {
            "line-width": MAP.stroke.selected,
            "line-pattern": "route-hatch",
          },
          filter: ["==", ["get", "hatched"], true],
        },
        insertMapLayerBefore(m, ZIndexLayer.STOP),
      );
      // Coloured edge lines over a selected hatched (non-main tram) line — the p.168 treatment on
      // top of the hatch, matching the base map: two route-coloured lines, each 1/3 of the selected
      // width, offset into the top and bottom thirds, capping the hatch to the centre third.
      for (const side of [-1, 1] as const) {
        m.addLayer(
          {
            id: `selected-route-hatch-edge-${side < 0 ? "a" : "b"}`,
            type: "line",
            source: "selected-route",
            layout: { "line-join": "round", "line-cap": "square" },
            paint: {
              "line-color": ["get", "color"],
              "line-width": MAP.stroke.selected / 3,
              "line-offset": (side * MAP.stroke.selected) / 3,
            },
            filter: ["==", ["get", "hatched"], true],
          },
          insertMapLayerBefore(m, ZIndexLayer.STOP),
        );
      }
      // Direction arrows for the selected route — the white inner arrow only, drawn ON TOP of the
      // highlight line (above the selected tier, below stops) so it stays visible inside the line.
      // (No outer here — the coloured arrow belongs to unselected routes; adding it would sit on top
      // of and hide the white one, which is what made the white arrows flicker away.) The
      // selected-route feature's coordinates are in shape (travel) order, so it points the right way.
      addRouteArrows(
        m,
        "selected-route",
        insertMapLayerBefore(m, ZIndexLayer.STOP),
        {
          variants: ["inner"],
        },
      );

      // Combined route-code labels along shared corridors: one label per corridor listing every
      // route's code (the icon text, sans badge), each code in its own route colour. Built into
      // the route-labels source; visibility mirrors routes-line via setFilter on the owner.
      m.addSource("route-labels", { type: "geojson", data: EMPTY_GEOJSON });
      m.addLayer(
        {
          id: "routes-code",
          type: "symbol",
          source: "route-labels",
          minzoom: MAP.zoom.label,
          // Point placement: the label features are pre-merged, pre-positioned points computed in
          // screen space (see the layout effect), not lines. Viewport-aligned + upright so combined
          // labels read horizontally. allow-overlap off is a safety net for any residual overlap.
          layout: {
            "icon-image": ["get", "icon"],
            // Rotate each (pre-merged) label to its corridor's local bearing so it reads along the
            // line; alignment "map" keeps it fixed to the track as the map moves.
            "icon-rotate": ["get", "rotate"],
            "icon-rotation-alignment": "map",
            "icon-allow-overlap": false,
            "icon-padding": 2,
          },
        },
        insertMapLayerBefore(m, ZIndexLayer.STOP),
      );

      // Debug overlay: a numbered dot at every vertex of the selected shape. Empty
      // unless the debug toggle is on and a shape is selected. Added last so it sits
      // on top. Labels declutter (text-allow-overlap false) — zoom in to see more.
      m.addSource("debug-points", { type: "geojson", data: EMPTY_GEOJSON });
      m.addLayer({
        id: "debug-points-circle",
        type: "circle",
        source: "debug-points",
        paint: {
          "circle-radius": 3,
          "circle-color": "#ff2d55",
          "circle-stroke-width": 1,
          "circle-stroke-color": "#ffffff",
        },
      });
      m.addLayer({
        id: "debug-points-label",
        type: "symbol",
        source: "debug-points",
        layout: {
          "text-field": ["to-string", ["get", "index"]],
          "text-font": [MAP.font],
          "text-size": 10,
          "text-offset": [0, -0.9],
          "text-allow-overlap": false,
        },
        paint: {
          "text-color": "#ff2d55",
          "text-halo-color": "#ffffff",
          "text-halo-width": 1.5,
        },
      });
      setMap(m);
    });
    return () => {
      m.remove();
    };
  }, []);

  // Change cursor to pointer when hovering over a route.
  React.useEffect(() => {
    if (!map) return;
    const enter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const leave = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("mouseenter", "routes-line", enter);
    map.on("mouseleave", "routes-line", leave);
    return () => {
      map.off("mouseenter", "routes-line", enter);
      map.off("mouseleave", "routes-line", leave);
    };
  }, [map]);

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
  const [gtfsStopMap, setGtfsStopMap] = React.useState<Map<
    string,
    Stop
  > | null>(null);
  // GTFS stop_id → TramTracker stop name, used to default tram-stop labels to the cleaner
  // TramTracker name (merged into stopMap below). null until loaded; a stop absent from it keeps
  // its GTFS name.
  const [tramStopNames, setTramStopNames] = React.useState<Map<
    string,
    string
  > | null>(null);
  // Synthetic future-rail stations (SRL, Melbourne Airport Rail) merged into
  // stopMap below, plus the stop_ids each future-line phase serves in order (for
  // highlighting when one of its variants is selected).
  const [futureStops, setFutureStops] = React.useState<Stop[]>([]);
  const [futureStopsByRoute, setFutureStopsByRoute] = React.useState<
    Map<string, string[]>
  >(new Map());
  const [liveShapeIds, setLiveShapeIds] = React.useState<Set<string>>(
    new Set(),
  );
  // Geometry for live vehicles' actual shapes (often non-"main" variants absent
  // from the main-shapes payload). Kept separate from shapesMap so it never
  // affects route-line rendering — used only for vehicle heading + fit-bounds.
  const [liveShapeGeom, setLiveShapeGeom] = React.useState<
    Map<string, Shape[]>
  >(new Map());

  // Load GTFS data. Stops are deferred to a separate non-blocking effect so the
  // heavier 960 KB payload doesn't delay the initial render.
  React.useEffect(() => {
    // Future-rail lines (SRL, Melbourne Airport Rail) are synthetic (built from OSM,
    // not GTFS) — merge them into the same maps so they flow through the whole
    // route/variant/render pipeline as normal modes.
    Promise.all([
      getRouteMap(),
      getMainShapes(),
      getSrlData(),
      getMarData(),
    ]).then(([routes, mainShapes, srl, mar]) => {
      const future = [srl, mar].filter((f) => f != null);
      const routeMap = routes ?? new Map();
      for (const f of future)
        for (const route of f.routes) routeMap.set(route.route_id, route);
      setRouteMap(routeMap);
      if (mainShapes) {
        const shapesMap = mainShapes.shapesMap;
        const metaMap = mainShapes.metaMap;
        for (const f of future) {
          for (const [shapeId, shapes] of f.shapesMap)
            shapesMap.set(shapeId, shapes);
          for (const [shapeId, meta] of f.metaMap) metaMap.set(shapeId, meta);
        }
        setShapesMap(shapesMap);
        setShapeMetaMap(metaMap);
        // Build initial trip→shape index by inverting the metadata map.
        // Representative trip_id per shape — covers most live vehicles.
        const initial = new Map<string, string>();
        for (const [shapeId, meta] of metaMap)
          initial.set(meta.trip_id, shapeId);
        setTripShapeMap(initial);
      }
      if (future.length) {
        setFutureStops(future.flatMap((f) => f.stops));
        setFutureStopsByRoute(
          new Map(future.flatMap((f) => [...f.stopsByRoute])),
        );
      }
    });
  }, []);

  // Merge the SRL stations into the GTFS stop map so they render like any other
  // stops. Separate source states, merged here, so neither load races the other.
  const stopMap = React.useMemo(() => {
    if (!gtfsStopMap)
      return futureStops.length
        ? new Map(futureStops.map((s) => [s.stop_id, s]))
        : null;
    const hasTramNames = !!tramStopNames && tramStopNames.size > 0;
    if (futureStops.length === 0 && !hasTramNames) return gtfsStopMap;
    const merged = new Map(gtfsStopMap);
    for (const s of futureStops) merged.set(s.stop_id, s);
    // Default tram stops to their TramTracker name (cleaner "A & B" form, no "#n"/"n-" clutter).
    // Clone the stop so the shared gtfsStopMap entry keeps its original GTFS name.
    if (hasTramNames) {
      for (const [id, name] of tramStopNames) {
        const s = merged.get(id);
        if (s && s.stop_name !== name)
          merged.set(id, { ...s, stop_name: name });
      }
    }
    return merged;
  }, [gtfsStopMap, futureStops, tramStopNames]);

  React.useEffect(() => {
    getStopMap().then((stops) => {
      if (stops) setGtfsStopMap(stops);
    });
    getTramStopNames().then(setTramStopNames);
  }, []);

  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const getVisibility = React.useCallback(
    (id: string) => !hiddenIds.has(id),
    [hiddenIds],
  );

  // Feeds with at least one visible route — a mode is "on" iff a route of it shows.
  // Derived from hiddenIds (the single source of truth for selection), it drives
  // stop/vehicle visibility by mode so hiding a whole mode hides its stops too.
  // Route_ids that actually appear in the filter (they have a shape). Shapeless
  // routes can't be unchecked, so they must not keep a feed permanently "active" —
  // otherwise unchecking every zone never empties activeFeeds and the fast paths
  // (idle vehicle poll, no stops) never trigger.
  const shapedRouteIds = React.useMemo(() => {
    const s = new Set<string>();
    if (shapeMetaMap)
      for (const m of shapeMetaMap.values()) if (m.route_id) s.add(m.route_id);
    return s;
  }, [shapeMetaMap]);

  const activeFeeds = React.useMemo(() => {
    const feeds = new Set<string>();
    if (routeMap) {
      for (const route of routeMap.values()) {
        if (!shapedRouteIds.has(route.route_id)) continue; // only toggleable routes gate visibility
        if (!hiddenIds.has(route.route_id))
          feeds.add(route.feed ?? String(route.route_type));
      }
    }
    return feeds;
  }, [routeMap, hiddenIds, shapedRouteIds]);

  const variantKinds = React.useMemo(() => {
    if (!shapeMetaMap) return new Map<string, VariantKind>();
    const kinds = new Map<string, VariantKind>();
    for (const [shapeId, meta] of shapeMetaMap) kinds.set(shapeId, meta.kind);
    return kinds;
  }, [shapeMetaMap]);

  // The route icon's "main" set — busiest pattern per (route, direction) + overrides. Shared by the
  // filter and every single-shape icon so their suffixes always agree.
  const mainShapeIds = React.useMemo(
    () => computeMainShapeIds(shapeMetaMap ?? new Map()),
    [shapeMetaMap],
  );

  // iconId → the per-corridor code specs, so the styleimagemissing handler can draw the label.
  const labelSpecsRef = React.useRef<Map<string, LabelSpec[]>>(new Map());
  // Colour-resolved, visibility-filtered corridors — the input to the screen-space label layout,
  // recomputed on colour/visibility change and re-laid-out on every pan/zoom.
  const labelItemsRef = React.useRef<LabelItem[]>([]);

  // Populate (or refresh) the routes GeoJSON source on data change.
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !shapeMetaMap) return;
    const source = map.getSource("routes") as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const routes = buildRoutesGeoJSON(routeMap, shapesMap, shapeMetaMap);
    source.setData(routes as Parameters<typeof source.setData>[0]);
  }, [map, routeMap, shapesMap, shapeMetaMap]);

  // Shared-corridor detection — the expensive geometry pass. Cached across recolours: it only
  // recomputes when the route geometry changes, not when the colour scheme is toggled.
  const corridors = React.useMemo(
    () =>
      routeMap && shapesMap && shapeMetaMap
        ? buildRouteCorridors(
            collectCorridorInput(routeMap, shapesMap, shapeMetaMap),
            (rid) => {
              const route = routeMap.get(rid);
              return route
                ? `${getRouteCode(route) ?? ""}|${route.route_type}`
                : rid;
            },
          )
        : [],
    [routeMap, shapesMap, shapeMetaMap],
  );

  // Screen-space label layout: merge corridor labels that would overlap at the current zoom, draw
  // their images, and set the (point) label features. Called both when the inputs change and on
  // every pan/zoom — so merged labels split back apart as tracks gain pixels between them.
  const rebuildLabels = React.useCallback(() => {
    if (!map) return;
    const labelSource = map.getSource("route-labels") as
      maplibregl.GeoJSONSource | undefined;
    if (!labelSource) return;
    const items = labelItemsRef.current;
    if (items.length === 0) {
      labelSource.setData(EMPTY_GEOJSON);
      return;
    }
    // Cull to the viewport before projecting every vertex.
    const b = map.getBounds();
    const [w, e, s, n] = [b.getWest(), b.getEast(), b.getSouth(), b.getNorth()];
    const vis = items.filter(
      (it) =>
        it.bbox[0] <= e &&
        it.bbox[2] >= w &&
        it.bbox[1] <= n &&
        it.bbox[3] >= s,
    );

    // Rendered box size for a label of `count` codes — mirrors makeLabelImage so overlap tests use
    // the true footprint.
    const H = MAP.stroke.routeIdentifier;
    const boxW = BOX.width * (H / BOX.height);
    const sizeOf = (count: number) => ({
      w: Math.max(1, count * boxW + Math.max(0, count - 1)),
      h: H,
    });

    const canvas = map.getCanvas();
    const placed = layoutLabels(
      vis,
      (c) => map.project(c as [number, number]),
      {
        spacingPx: LABEL_SPACING,
        maxSlots: MAX_LABEL_SLOTS,
        pad: 96,
        bounds: { w: canvas.clientWidth, h: canvas.clientHeight },
        sizeOf,
        mergeAngleDeg: 5, // don't fuse labels whose lines cross at a wider angle than this
        maxBendDeg: 20, // drop a label where the line bends more than this across the label's width
      },
    );

    const specsByIcon = new Map<string, LabelSpec[]>();
    const features = placed.map((pl) => {
      const icon =
        LABEL_ICON_PREFIX +
        pl.specs.map((sp) => `${sp.code}|${sp.bg}|${sp.text}`).join("~");
      if (!specsByIcon.has(icon)) specsByIcon.set(icon, pl.specs);
      // Pre-generate so collision sees the real width; cached by icon id across recomputes.
      if (!map.hasImage(icon))
        map.addImage(icon, makeLabelImage(pl.specs), { pixelRatio: LABEL_PR });
      return {
        type: "Feature" as const,
        properties: { icon, rotate: pl.rotate },
        geometry: { type: "Point" as const, coordinates: [pl.lon, pl.lat] },
      };
    });
    labelSpecsRef.current = specsByIcon;
    labelSource.setData({ type: "FeatureCollection", features } as Parameters<
      typeof labelSource.setData
    >[0]);
  }, [map]);

  // Colour + visibility pass — cheap. Resolves each corridor's visible route codes to their current
  // colours (route colour, or the night / service-network override), builds the layout input, then
  // lays out once. Re-runs on a colour or visibility toggle.
  React.useEffect(() => {
    if (!map || !routeMap) return;
    const items: LabelItem[] = [];
    for (const co of corridors) {
      // Split the corridor's codes by route_type into a separate label item per type, so the layout
      // only ever merges same-type labels (a train and a bus that overlap stay distinct).
      const byType = new Map<number, LabelItem["entries"]>();
      for (const rid of co.routeIds) {
        if (hiddenIds.has(rid)) continue; // hidden route: drop its code from the label
        if (nightMode && !NIGHT_ROUTE_IDS.has(rid)) continue;
        const route = routeMap.get(rid);
        if (!route) continue;
        const { polylineColor, textColor } = getRouteColors(route);
        const feed = route.feed ?? String(route.route_type);
        const overridden = nightMode || networkModes.has(feed);
        const bg = nightMode
          ? COLORS.night
          : networkModes.has(feed)
            ? (MODE_COLORS.get(feed) ?? polylineColor)
            : polylineColor;
        // Order key: mode first, then route within the mode — matches the line stacking.
        const order =
          (MODE_RANK.get(feed) ?? MODES.length) * MODE_RANK_SCALE +
          routeZOrder(rid);
        const entry = {
          spec: {
            code: getRouteCode(route) ?? "",
            bg,
            text: overridden ? COLORS.white : textColor,
          },
          z: order,
        };
        (
          byType.get(route.route_type) ??
          byType.set(route.route_type, []).get(route.route_type)!
        ).push(entry);
      }
      if (byType.size === 0) continue;
      let minLon = Infinity;
      let minLat = Infinity;
      let maxLon = -Infinity;
      let maxLat = -Infinity;
      for (const [lon, lat] of co.coords) {
        if (lon < minLon) minLon = lon;
        if (lat < minLat) minLat = lat;
        if (lon > maxLon) maxLon = lon;
        if (lat > maxLat) maxLat = lat;
      }
      const bbox: [number, number, number, number] = [
        minLon,
        minLat,
        maxLon,
        maxLat,
      ];
      for (const [type, entries] of byType)
        items.push({ type, entries, coords: co.coords, bbox });
    }
    // Lowest-mode corridors first, so they seed clusters (label anchor + bearing come from them).
    const minZ = (it: LabelItem) =>
      it.entries.reduce((m, e) => Math.min(m, e.z), Infinity);
    items.sort((a, b) => minZ(a) - minZ(b));
    labelItemsRef.current = items;
    rebuildLabels();
  }, [
    map,
    corridors,
    routeMap,
    nightMode,
    networkModes,
    hiddenIds,
    rebuildLabels,
  ]);

  // Re-lay-out on pan/zoom so merges reflect the current screen positions.
  React.useEffect(() => {
    if (!map) return;
    const onMoveEnd = () => rebuildLabels();
    map.on("moveend", onMoveEnd);
    return () => void map.off("moveend", onMoveEnd);
  }, [map, rebuildLabels]);

  // Route-code labels visibility toggle (from the filter panel).
  React.useEffect(() => {
    if (!map || !map.getLayer("routes-code")) return;
    map.setLayoutProperty(
      "routes-code",
      "visibility",
      showRouteLabels ? "visible" : "none",
    );
  }, [map, showRouteLabels]);

  // Direction-arrow visibility toggle (from the filter panel) — the route-coloured arrows under
  // every line and the white arrow on the selected route.
  React.useEffect(() => {
    if (!map) return;
    const visibility = showArrows ? "visible" : "none";
    for (const id of ["routes-arrow-outer", "selected-route-arrow-inner"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
    }
  }, [map, showArrows]);

  // Track the map zoom (on settle) so the panel can disable toggles for layers hidden at this zoom.
  React.useEffect(() => {
    if (!map) return;
    const onZoom = () => setZoom(map.getZoom());
    onZoom();
    map.on("zoomend", onZoom);
    return () => void map.off("zoomend", onZoom);
  }, [map]);

  // Draw each combined-label image on demand: MapLibre asks for an icon id the layer needs but
  // hasn't got; we render the row of coloured code boxes for that corridor's route set.
  React.useEffect(() => {
    if (!map) return;
    const onMissing = (e: { id: string }) => {
      const { id } = e;
      if (!id.startsWith(LABEL_ICON_PREFIX) || map.hasImage(id)) return;
      const specs = labelSpecsRef.current.get(id);
      if (specs?.length)
        map.addImage(id, makeLabelImage(specs), { pixelRatio: LABEL_PR });
    };
    map.on("styleimagemissing", onMissing);
    return () => {
      map.off("styleimagemissing", onMissing);
    };
  }, [map]);

  // Update the routes-line filter + colour whenever visibility/network state
  // changes. Networked modes ("service network" view) render in their single mode
  // colour within this same layer — not a separate overlay — so line-sort-key
  // keeps every route line (networked or not) in one consistent mode z-order.
  React.useEffect(() => {
    if (!map || !map.getLayer("routes-line")) return;
    // Visibility is driven solely by hiddenIds now (a hidden mode = all its routes
    // hidden), so there's no separate per-mode enabled flag to AND in here.
    const notHidden = [
      "!",
      ["in", ["get", "route_id"], ["literal", [...hiddenIds]]],
    ];
    // Night Network view: keep only routes that run all-night services.
    const nightOnly = nightMode
      ? [["in", ["get", "route_id"], ["literal", [...NIGHT_ROUTE_IDS]]]]
      : [];
    const isTram = ["==", ["get", "route_type"], RouteType.Tram];
    // "Not the main route" uses the same set as the a/d icon suffix (mainShapeIds, busiest pattern
    // per direction) — NOT the ingest kind, which can tag a promoted tail "main" even when it shows
    // an "a" suffix. A non-main tram is any tram shape not in that set — an "alternative service".
    const nonMainTram = [
      "all",
      isTram,
      ["!", ["in", ["get", "shape_id"], ["literal", [...mainShapeIds]]]],
    ];
    // routes-line draws each route's main shape plus every tram shape (a non-main tram's coloured
    // base; the white hatch marks are overlaid by routes-line-hatch).
    const filter = [
      "all",
      ["any", ["==", ["get", "is_main"], true], isTram],
      notHidden,
      ...nightOnly,
    ] as unknown as FilterExpr;
    map.setFilter("routes-line", filter);
    // Direction arrows: same routes as routes-line (the layer's minzoom gates when it appears).
    if (map.getLayer("routes-arrow-outer"))
      map.setFilter("routes-arrow-outer", filter);
    // The double-line white centre: same visibility, over the double-line routes (Stony Point,
    // Racecourse) only.
    if (map.getLayer("routes-line-double")) {
      map.setFilter("routes-line-double", [
        "all",
        notHidden,
        ...nightOnly,
        ["in", ["get", "route_id"], ["literal", [...DOUBLE_LINE_ROUTE_IDS]]],
      ] as unknown as FilterExpr);
    }
    // The hatch marks and the coloured edge lines that cap them: non-main tram variants, same
    // visibility.
    for (const id of [
      "routes-line-hatch",
      "routes-line-hatch-edge-a",
      "routes-line-hatch-edge-b",
    ]) {
      if (map.getLayer(id)) {
        map.setFilter(id, [
          "all",
          nonMainTram,
          notHidden,
          ...nightOnly,
        ] as unknown as FilterExpr);
      }
    }
    // The combined labels are filtered at build time (hidden/night routes dropped from each label's
    // code set in the layout pass), so the routes-code layer needs no MapLibre filter.

    const networked = [...networkModes];
    // Night view overrides everything with the single night colour; otherwise the
    // service-network single-colour override, else each route's own colour.
    const colorExpr = (nightMode
      ? COLORS.night
      : networked.length > 0
        ? [
            "match",
            ["get", "feed"],
            ...networked.flatMap((f) => [f, MODE_COLORS.get(f) ?? "#000000"]),
            ["get", "color"],
          ]
        : ["get", "color"]) as unknown as maplibregl.ExpressionSpecification;
    map.setPaintProperty("routes-line", "line-color", colorExpr);
    // Direction arrows follow the same colour as the lines: the single mode colour in the
    // service-network view (and the night colour in Night Network), else each route's own colour.
    if (map.getLayer("routes-arrow-outer"))
      map.setPaintProperty("routes-arrow-outer", "icon-color", colorExpr);
  }, [map, hiddenIds, networkModes, nightMode, mainShapeIds]);

  // Refs so click handlers always see the latest data without re-registering.
  const shapeMetaMapRef = React.useRef(shapeMetaMap);
  React.useEffect(() => {
    shapeMetaMapRef.current = shapeMetaMap;
  }, [shapeMetaMap]);
  const shapesMapRef = React.useRef(shapesMap);
  React.useEffect(() => {
    shapesMapRef.current = shapesMap;
  }, [shapesMap]);
  const liveShapeGeomRef = React.useRef(liveShapeGeom);
  React.useEffect(() => {
    liveShapeGeomRef.current = liveShapeGeom;
  }, [liveShapeGeom]);

  // Track in-flight shape fetches so we don't double-fetch the same shape_id.
  const loadingShapeIdsRef = React.useRef(new Set<string>());
  const loadingLiveShapesRef = React.useRef(new Set<string>());

  // The `selected` we last fit the map to. The on-demand fit effect re-runs whenever
  // tripShapeMap grows (every vehicle poll), so we fit only when this differs — i.e.
  // on a genuine new selection — never on a routine position update.
  const fittedSelectionRef = React.useRef<Selected | null>(null);

  // Batch-load geometry for live vehicles' shapes that aren't already available
  // (main shapes live in shapesMap). Without this, vehicles on non-"main" shape
  // variants — most trams and trains — have no geometry to infer a heading from.
  React.useEffect(() => {
    const missing = [...liveShapeIds].filter(
      (id) =>
        !shapesMapRef.current?.has(id) &&
        !liveShapeGeomRef.current.has(id) &&
        !loadingLiveShapesRef.current.has(id),
    );
    if (missing.length === 0) return;
    missing.forEach((id) => loadingLiveShapesRef.current.add(id));
    let cancelled = false;
    getShapesByIds(missing).then((loaded) => {
      missing.forEach((id) => loadingLiveShapesRef.current.delete(id));
      if (cancelled || loaded.size === 0) return;
      setLiveShapeGeom((prev) => {
        const next = new Map(prev);
        for (const [id, shapes] of loaded) next.set(id, shapes);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [liveShapeIds]);

  // Geometry passed to Vehicles for heading + fit-bounds: main shapes plus any
  // live variants loaded above. Rendering keeps using main-only shapesMap.
  const vehicleShapesMap = React.useMemo(() => {
    if (liveShapeGeom.size === 0) return shapesMap;
    const merged = new Map(shapesMap ?? []);
    for (const [id, shapes] of liveShapeGeom)
      if (!merged.has(id)) merged.set(id, shapes);
    return merged;
  }, [shapesMap, liveShapeGeom]);

  // Draw the selected-route highlight — the selected trip's exact shape. A selected
  // vehicle carries no trip object, so resolve its shape via the vehicle's trip_id
  // (same as buses). If the trip_id isn't in the static GTFS (an out-of-date feed),
  // it simply doesn't highlight — we never guess or fall back to the whole route.
  React.useEffect(() => {
    const source = map?.getSource("selected-route") as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const debugSource = map?.getSource("debug-points") as
      maplibregl.GeoJSONSource | undefined;
    const clear = () => {
      source.setData(EMPTY_GEOJSON);
      debugSource?.setData(EMPTY_GEOJSON);
    };

    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const shapeId =
      selected.trip?.shape_id ??
      (vehicleTripId ? tripShapeMap?.get(vehicleTripId) : undefined);
    const shapes = shapeId ? vehicleShapesMap?.get(shapeId) : undefined;
    if (!shapeId || !shapes) {
      clear();
      return;
    }

    const coordinates = lineCoords(shapes);
    if (coordinates.length < 2) {
      clear();
      return;
    }

    // Log the selected shape's points for debugging.
    console.log(
      `selected shape ${shapeId} (${coordinates.length} points)`,
      coordinates,
    );

    const routeId =
      selected.trip?.route_id ?? shapeMetaMap?.get(shapeId)?.route_id;
    const route = routeId ? routeMap?.get(routeId) : undefined;
    const color = route
      ? getRouteColors(route).polylineColor
      : COLORS.unknownRoute;
    // An alternative service (p.168): a selected tram variant that isn't its route's main shape is
    // drawn hatched (via selected-route-hatch), matching how non-main trams render on the base map.
    // "Main" = mainShapeIds (the a/d suffix's set), so this matches the a/d the user sees.
    const hatched =
      route?.route_type === RouteType.Tram && !mainShapeIds.has(shapeId);

    source.setData({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { color, hatched },
          geometry: { type: "LineString", coordinates },
        },
      ],
    } as Parameters<typeof source.setData>[0]);

    // Debug: one numbered dot per shape vertex (index = position in the ordered
    // point list). Opt-in — otherwise the layer stays empty.
    debugSource?.setData(
      debugMode
        ? {
            type: "FeatureCollection",
            features: coordinates.map((coord, index) => ({
              type: "Feature",
              properties: { index },
              geometry: { type: "Point", coordinates: coord },
            })),
          }
        : EMPTY_GEOJSON,
    );
  }, [
    map,
    selected,
    tripShapeMap,
    vehicleShapesMap,
    shapeMetaMap,
    routeMap,
    debugMode,
    mainShapeIds,
  ]);

  // When selection changes to a shape not yet in shapesMap, fetch it on demand
  // and fit the map to it once it arrives. If the selected vehicle's trip_id is
  // not yet in tripShapeMap, resolve it first via the trips endpoint.
  React.useEffect(() => {
    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const shapeId =
      selected.trip?.shape_id ??
      (vehicleTripId ? tripShapeMap?.get(vehicleTripId) : undefined);

    // Fit the map at most once per selection. This effect also re-runs on every poll
    // (tripShapeMap grows as vehicles come and go), and we must not re-pan/zoom then.
    const isNewSelection = fittedSelectionRef.current !== selected;
    // A selected vehicle zooms onto the vehicle itself, not the whole route — so only
    // fit-to-shape for a trip (route-line) selection. The shape is still fetched below
    // to draw the highlighted line.
    const fitToShape = isNewSelection && !selected.vehicle;

    // Zoom onto a newly selected vehicle (like the panel's focus button), from any
    // entry point — a marker click or a departures-board jump. Runs before the
    // shape-fetch logic below so it fires regardless of whether the shape is loaded.
    if (isNewSelection && selected.vehicle) {
      fittedSelectionRef.current = selected;
      const pos = selected.vehicle.position;
      if (map && pos?.latitude != null && pos?.longitude != null) {
        map.flyTo({
          center: [pos.longitude, pos.latitude],
          zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.vehicle),
        });
      }
    }

    // trip_id known but shape not resolved yet — fetch the trip to get shape_id
    if (
      !shapeId &&
      vehicleTripId &&
      tripShapeMap &&
      !tripShapeMap.has(vehicleTripId)
    ) {
      let cancelled = false;
      getTripsByIds([vehicleTripId]).then((trips) => {
        if (cancelled) return;
        const trip = trips[0];
        if (trip?.shape_id) {
          setTripShapeMap((prev) => {
            const next = new Map(prev ?? []);
            next.set(vehicleTripId, trip.shape_id!);
            return next;
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (!shapeId || !shapesMapRef.current) return;
    // Preloaded main shape — a trip's onClick already fit to it (a vehicle flies to itself).
    if (shapesMapRef.current.has(shapeId)) return;

    // A live vehicle's shape is already loaded in liveShapeGeom (for its marker /
    // heading). Fit to it — onClick couldn't, it only sees shapesMap — but do NOT
    // refetch it into shapesMap: that rebuilds the entire routes source (setData over
    // every shape) for a variant that routes-line doesn't even draw (is_main only).
    // This is the main extra cost of selecting a metro/regional vehicle, which often
    // runs a non-main shape (trams/buses run main shapes, so they never hit this).
    const live = liveShapeGeomRef.current?.get(shapeId);
    if (live) {
      if (fitToShape) {
        fittedSelectionRef.current = selected;
        const bounds = shapeBounds(live);
        if (bounds && map) map.fitBounds(bounds, { padding: FIT_PADDING });
      }
      return;
    }

    // Cold shape (e.g. a variant/route-line click on an unloaded, non-live shape) — fetch it into
    // liveShapeGeom, NOT shapesMap. shapesMap drives the routes source and the corridor-label memo,
    // both of which would rebuild across every shape (a large lag spike) for a variant that
    // routes-line doesn't even draw. The selected-route highlight reads vehicleShapesMap (shapesMap
    // + liveShapeGeom), so the polyline still renders; the labels stay untouched.
    if (loadingShapeIdsRef.current.has(shapeId)) return;
    let cancelled = false;
    loadingShapeIdsRef.current.add(shapeId);
    getShapeById(shapeId).then((shapes) => {
      loadingShapeIdsRef.current.delete(shapeId);
      if (cancelled || !shapes) return;
      setLiveShapeGeom((prev) => {
        if (prev.has(shapeId)) return prev;
        const next = new Map(prev);
        next.set(shapeId, shapes);
        return next;
      });
      if (fitToShape) {
        fittedSelectionRef.current = selected;
        const bounds = shapeBounds(shapes);
        if (bounds && map) map.fitBounds(bounds, { padding: FIT_PADDING });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selected, tripShapeMap, map]);

  // Click a route line → select it and highlight it.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapLayerMouseEvent) => {
      // A stop under the cursor takes precedence — let the stops layer's own click
      // handler select it instead of selecting the route line beneath it.
      if (
        map.getLayer("stops-circle") &&
        map.queryRenderedFeatures(e.point, { layers: ["stops-circle"] })
          .length > 0
      )
        return;
      const feature = e.features?.[0];
      if (!feature?.properties) return;
      const shapeId = feature.properties.shape_id as string;
      const meta = shapeMetaMapRef.current?.get(shapeId);
      if (!meta) return;
      const trip: Trip = {
        trip_id: meta.trip_id,
        route_id: meta.route_id as Trip["route_id"],
        shape_id: shapeId,
        trip_headsign: meta.headsign,
        direction_id: meta.direction as Direction,
        service_id: "",
      };
      setSelected({ trip });
      const shapes = shapesMapRef.current?.get(shapeId);
      const bounds = shapes ? shapeBounds(shapes) : null;
      if (bounds) map.fitBounds(bounds, { padding: FIT_PADDING });
    };
    map.on("click", "routes-line", handler);
    return () => {
      map.off("click", "routes-line", handler);
    };
  }, [map]);

  // Click on empty map → deselect.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapMouseEvent) => {
      // rail-clusters-fill included so clicking a station hull isn't treated as an empty-map click
      // (its own handler selects the station); otherwise this would immediately deselect it.
      const layers = [
        "routes-line",
        "stops-circle",
        "rail-clusters-fill",
      ].filter((id) => map.getLayer(id));
      const features = map.queryRenderedFeatures(e.point, { layers });
      if (features.length === 0) setSelected({});
    };
    map.on("click", handler);
    return () => {
      map.off("click", handler);
    };
  }, [map]);

  // Poll realtime vehicle positions.
  const [vehicleMap, setVehicleMap] = React.useState<
    Map<string, transit_realtime.IVehiclePosition>
  >(new Map());
  const markersMapRef = React.useRef(new Map<string, maplibregl.Marker[]>());

  // Ref so the poll callback always reads the latest tripShapeMap without being
  // a dependency (avoids restarting the interval on every trip resolution).
  const tripShapeMapRef = React.useRef(tripShapeMap);
  React.useEffect(() => {
    tripShapeMapRef.current = tripShapeMap;
  }, [tripShapeMap]);

  // Ref so the poll can early-out when nothing is visible without restarting the
  // interval on every mode toggle.
  const activeFeedsRef = React.useRef(activeFeeds);
  React.useEffect(() => {
    activeFeedsRef.current = activeFeeds;
  }, [activeFeeds]);
  const updateRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    if (!routeMap || !shapesMap) return;

    const update = async () => {
      // All modes/zones unchecked → nothing to show. Skip the fetch and the heavy
      // per-vehicle resolution entirely (the Vehicles layer unmounts its markers).
      if (activeFeedsRef.current.size === 0) return;
      try {
        const response = await fetch("/api/gtfs/vehiclepositions");
        const feed: transit_realtime.IFeedMessage = await response.json();

        const newShapeIds: string[] = [];
        const unknownTripIds: string[] = [];
        feed.entity?.forEach(({ vehicle }) => {
          if (!vehicle) return;
          const tripId = vehicle.trip?.tripId;
          if (!tripId) return;
          const shapeId = tripShapeMapRef.current?.get(tripId);
          if (shapeId) newShapeIds.push(shapeId);
          else if (!tripShapeMapRef.current?.has(tripId))
            unknownTripIds.push(tripId);
        });

        if (newShapeIds.length > 0) {
          setLiveShapeIds((prev) => {
            const toAdd = newShapeIds.filter((id) => !prev.has(id));
            if (toAdd.length === 0) return prev;
            return new Set([...prev, ...toAdd]);
          });
        }

        // Batch-resolve any trip_ids not yet in the cache via ?trip_id=X,Y,...
        if (unknownTripIds.length > 0) {
          getTripsByIds(unknownTripIds).then((trips) => {
            const updates: [string, string][] = [];
            for (const trip of trips) {
              if (trip.trip_id && trip.shape_id)
                updates.push([trip.trip_id, trip.shape_id]);
            }
            if (updates.length === 0) return;
            setTripShapeMap((prev) => {
              const next = new Map(prev ?? []);
              updates.forEach(([tid, sid]) => next.set(tid, sid));
              return next;
            });
            setLiveShapeIds((prev) => {
              const toAdd = updates
                .map(([, sid]) => sid)
                .filter((id) => !prev.has(id));
              if (toAdd.length === 0) return prev;
              return new Set([...prev, ...toAdd]);
            });
          });
        }

        setVehicleMap((prev) => {
          const next = new Map(prev);
          const seen = new Set<string>();
          feed.entity?.forEach(({ vehicle }) => {
            if (!vehicle) return;
            const id = vehicle.vehicle?.id ?? vehicle.trip?.tripId;
            if (!id) return;
            next.set(id, vehicle);
            seen.add(id);
          });
          prev.forEach((_, id) => {
            if (seen.has(id)) return;
            next.delete(id);
            markersMapRef.current.get(id)?.forEach((marker) => marker.remove());
            markersMapRef.current.delete(id);
          });
          return next;
        });
      } catch {
        // transient fetch/parse errors are ignored; next poll retries
      }
    };

    updateRef.current = update;
    update();
    const interval = setInterval(update, UPDATE_INTERVAL);
    return () => clearInterval(interval);
  }, [routeMap, shapesMap]);

  // Refresh immediately when zones go from all-off to something visible, so vehicles
  // reappear at once rather than after the next poll tick.
  const wasEmptyRef = React.useRef(activeFeeds.size === 0);
  React.useEffect(() => {
    const nowEmpty = activeFeeds.size === 0;
    if (wasEmptyRef.current && !nowEmpty) updateRef.current?.();
    wasEmptyRef.current = nowEmpty;
  }, [activeFeeds]);

  const selectedContextValue = React.useMemo(
    () => ({ selected, setSelected }),
    // setSelected is a stable React dispatcher; selected is the only real dep.

    [selected],
  );

  const mapContextValue = React.useMemo(
    () => ({
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      vehicleMap,
      futureStopsByRoute,
      hiddenIds,
      getVisibility,
      setHiddenIds,
      showTracks,
      setShowTracks,
      railNetwork,
      setRailNetwork,
      showVehicles,
      setShowVehicles,
      showVehicleId,
      setShowVehicleId,
      showVehicleLabel,
      setShowVehicleLabel,
      showVehicleType,
      setShowVehicleType,
      showVehicleUpdated,
      setShowVehicleUpdated,
      debugMode,
      setDebugMode,
      showRouteLabels,
      setShowRouteLabels,
      showArrows,
      setShowArrows,
      showTicks,
      setShowTicks,
      zoom,
      liveShapeIds,
      variantKinds,
      mainShapeIds,
      networkModes,
      setNetworkModes,
      nightMode,
      setNightMode,
      activeFeeds,
    }),
    // setState dispatchers (setHiddenIds, setShowTracks, etc.) are stable — omitted from deps.

    [
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      vehicleMap,
      futureStopsByRoute,
      hiddenIds,
      getVisibility,
      showTracks,
      railNetwork,
      showVehicles,
      showVehicleId,
      showVehicleLabel,
      showVehicleType,
      showVehicleUpdated,
      debugMode,
      showRouteLabels,
      showArrows,
      showTicks,
      zoom,
      liveShapeIds,
      variantKinds,
      mainShapeIds,
      networkModes,
      nightMode,
      activeFeeds,
    ],
  );

  // Vehicle markers follow the selection, mirroring the stops/ticks. Isolate a single vehicle whenever
  // we know its id — a pinned live vehicle, OR the vehicle id a clicked departure carries (so an
  // upcoming departure shows just that one vehicle, wherever it is, not every vehicle on the route).
  // Keyed the same way as vehicleMap (vehicle id, else trip id); null → browse view.
  const selectedVehicleId =
    selected.vehicle?.vehicle?.id ??
    selected.vehicle?.trip?.tripId ??
    selected.departure?.vehicleRef ??
    (selected.departure?.vehicleNo != null
      ? String(selected.departure.vehicleNo)
      : null) ??
    null;
  // A route/variant picked with no vehicle id (map line / filter panel) shows only the vehicles running
  // that exact variant — not every vehicle on the route. Vehicles.tsx matches by the shape's *pattern*
  // (a variant), because PTV reissues one pattern's geometry under several shape_ids per service period,
  // so a running vehicle usually reports a different shape_id from the variant's representative.
  const selectedShapeId =
    !selectedVehicleId && selected.trip
      ? (selected.trip.shape_id ?? null)
      : null;

  return (
    <div className="relative h-screen w-screen overflow-hidden">
      <SelectedContext.Provider value={selectedContextValue}>
        <MapContext.Provider value={mapContextValue}>
          <Filters />
          <RailNetwork />
          <TrackLayout />
          <Navigation />
          <Information selected={selected} />
          {selected.station && (
            <StationInformation station={selected.station} />
          )}
          <Stops />
          <RailClusters />
          <MarkersMapContext.Provider value={markersMapRef}>
            <div ref={mapContainer} className="absolute inset-0 z-0 h-full" />
            <Vehicles
              map={map}
              routeMap={routeMap}
              shapesMap={vehicleShapesMap}
              tripShapeMap={tripShapeMap}
              shapeMetaMap={shapeMetaMap}
              vehicleMap={vehicleMap}
              getVisibility={getVisibility}
              selectedVehicleId={selectedVehicleId}
              selectedShapeId={selectedShapeId}
              setSelected={setSelected}
              variantKinds={variantKinds}
            />
          </MarkersMapContext.Provider>
        </MapContext.Provider>
      </SelectedContext.Provider>
    </div>
  );
}

export default Maps;
