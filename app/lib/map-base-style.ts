// PTV geographic base map, as a pure transform over the Liberty style JSON, so
// `scripts/build-map-style.ts` can bake `public/map-style.json` offline and the first frame is already
// PTV-styled (a runtime restyle on `load` flashed Liberty's colours).
//
// Only the geographic base (land/water/roads/rail/labels); the transit overlays are added at runtime in
// maps.tsx. The wetland "swamp" dots are a runtime canvas image, so wetlands are baked flat open-land
// green here.
import { COLORS, MAP } from "../constants";

// Enough of a MapLibre style to mutate, without pulling the browser-only maplibre-gl into the Node build
// script.
type MutableLayer = {
  filter?: unknown;
  id: string;
  layout?: Record<string, unknown>;
  maxzoom?: number;
  minzoom?: number;
  paint?: Record<string, unknown>;
  source?: string;
  "source-layer"?: string;
  type: string;
};

export type StyleJson = {
  [key: string]: unknown;
  glyphs?: string;
  layers: MutableLayer[];
  sources: Record<string, unknown>;
  sprite?: string;
};

// Liberty omits fills for landuse class="park" and "grass" (urban parks like Flagstaff Gardens); injected
// beneath the building layer.
const INJECTED_LANDUSE_LAYERS: { filter: unknown; id: string }[] = [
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

// Liberty's low fill-opacity composites these over each other; with the colours replaced outright, reset
// to 1.
const OPACITY_RESETS = ["park", "landcover_grass", "landcover_wood"];

// Place / road labels → PTV geographic typography (Master Style Guide p.174): size (a multiple of Y, via
// MAP.text), colour and case per category. Network Grey, no halo, except State (75% tint, uppercase) and
// street names (40% tint). Liberty has no "suburb" class (suburbs fall under label_other), so every
// city/town/village/other place takes the Suburb style. POIs are hidden (HIDDEN_LAYERS).
const TEXT_LABELS: {
  color: string;
  id: string;
  size: number;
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

// Hidden outright: all POIs (the map is about the transit network it draws itself) and road route-number
// shields ("A60", "M1").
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

// PTV road stroke weight (px) by class (freeway > major > minor > local); links/ramps and the small
// classes ride at local weight. Matched by substring to track Liberty's sub-layers.
function roadClassWidth(id: string): number {
  if (/_link/.test(id)) return MAP.stroke.road.local; // motorway/other ramps ride at local weight
  if (/motorway/.test(id)) return MAP.stroke.road.freeway;
  if (/(trunk|primary)/.test(id)) return MAP.stroke.road.major;
  if (/(secondary|tertiary)/.test(id)) return MAP.stroke.road.minor;
  return MAP.stroke.road.local;
}

// Pavement casing px beyond the road fill each side: a flat white ribbon with a thin edge, not Liberty's
// zoom-scaled casing.
const ROAD_CASING_EDGE = 1;

const setPaint = (layer: MutableLayer, prop: string, value: unknown) => {
  (layer.paint ??= {})[prop] = value;
};
const setLayout = (layer: MutableLayer, prop: string, value: unknown) => {
  (layer.layout ??= {})[prop] = value;
};

// Restyle Liberty's road/rail/tunnel/bridge lines to the PTV base, matched by id pattern to survive
// Liberty renaming sub-layers:
// • Car roads: Liberty colours by class with orange casings; PTV draws flat white ribbons (fill `road`,
//   casing `pavement`, sized by class weight + edge).
// • Rail: the PTV train weight, and the railway-tie "hatching" becomes the PTV dashed device. Colour
//   stays Liberty's grey; our overlays draw the network on top.
function applyRoadStyle(layers: MutableLayer[]) {
  for (const layer of layers) {
    if (layer.type !== "line") continue;
    const id = layer.id;
    if (!/^(road|bridge|tunnel)_/.test(id)) continue;
    if (/hatching/.test(id)) {
      // Railway ties (PTV train dashed device). dasharray units are line-widths, so divide to keep the
      // ratio at any scale.
      const { line, dash, gap } = MAP.stroke.train.dashed;
      setPaint(layer, "line-width", line);
      setPaint(layer, "line-dasharray", [dash / line, gap / line]);
      continue;
    }
    if (/rail/.test(id)) {
      setPaint(layer, "line-width", MAP.stroke.train.solid);
      continue;
    }
    const isCasing = id.endsWith("_casing");
    const width = roadClassWidth(id);
    setPaint(
      layer,
      "line-color",
      isCasing ? COLORS.map.pavement : COLORS.map.road,
    );
    setPaint(
      layer,
      "line-width",
      isCasing ? width + 2 * ROAD_CASING_EDGE : width,
    );
    // Liberty's dashed footpaths read as dotted against the flat pavement base.
    if (/path_pedestrian/.test(id) && !isCasing)
      setPaint(layer, "line-dasharray", [1, 0]);
  }
}

// Mutate a Liberty style object into the PTV geographic base, in place (also returned).
export function transformBaseStyle(style: StyleJson): StyleJson {
  const layers = style.layers;
  const byId = new Map(layers.map((l) => [l.id, l]));

  // Just beneath the building layer (else at the end).
  const buildingIdx = layers.findIndex((l) => l.id === "building");
  const insertAt = buildingIdx >= 0 ? buildingIdx : layers.length;
  const injected: MutableLayer[] = INJECTED_LANDUSE_LAYERS.filter(
    ({ id }) => !byId.has(id),
  ).map(({ id, filter }) => ({
    id,
    type: "fill",
    source: "openmaptiles",
    "source-layer": "landuse",
    filter,
  }));
  layers.splice(insertAt, 0, ...injected);
  for (const l of injected) byId.set(l.id, l);

  for (const [id, prop, key] of PTV_STYLE_OVERRIDES) {
    const l = byId.get(id);
    if (l) setPaint(l, prop, COLORS.map[key]);
  }
  for (const id of OPACITY_RESETS) {
    const l = byId.get(id);
    if (l) setPaint(l, "fill-opacity", 1);
  }
  // PTV stream weight; the colour is in PTV_STYLE_OVERRIDES.
  for (const id of ["waterway_tunnel", "waterway_river", "waterway_other"]) {
    const l = byId.get(id);
    if (l) setPaint(l, "line-width", MAP.stroke.stream);
  }
  applyRoadStyle(layers);
  for (const { id, size, color, transform } of TEXT_LABELS) {
    const l = byId.get(id);
    if (!l) continue;
    setPaint(l, "text-color", color);
    setPaint(l, "text-halo-width", 0);
    setLayout(l, "text-size", size);
    setLayout(l, "text-transform", transform);
  }
  for (const id of HIDDEN_LAYERS) {
    const l = byId.get(id);
    if (l) setLayout(l, "visibility", "none");
  }
  // NetworkSans (locally hosted SDF glyphs) for every base text layer; app layers set [MAP.font]
  // directly. Letter spacing zeroed: Liberty's 0.1–0.2em tracking, tuned for Noto, reads too loose in
  // NetworkSans.
  style.glyphs = MAP.glyphsUrl;
  for (const layer of layers) {
    if (layer.type !== "symbol") continue;
    setLayout(layer, "text-font", [MAP.font]);
    setLayout(layer, "text-letter-spacing", 0);
  }

  // The app adds its own 3D buildings at runtime.
  const b3d = layers.findIndex((l) => l.id === "building-3d");
  if (b3d >= 0) layers.splice(b3d, 1);

  // Wetlands: the PTV "Swamp" dot pattern is a runtime canvas image (maps.tsx). Paint flat open land
  // here, dropping Liberty's grass-icon fill-pattern (which needs its sprite), so none of Liberty's
  // wetland shows first.
  const wetland = byId.get("landcover_wetland");
  if (wetland) {
    setPaint(wetland, "fill-color", COLORS.map.openLand1);
    setPaint(wetland, "fill-opacity", 1);
    if (wetland.paint) delete wetland.paint["fill-pattern"];
  }

  return style;
}
