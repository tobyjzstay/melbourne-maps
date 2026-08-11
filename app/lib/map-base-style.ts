// PTV geographic base map, as a pure transform over the Liberty style JSON.
//
// The app used to load Liberty's remote style and mutate ~dozens of its layers on the map's `load`
// event to reach the PTV Mapping Base Palette. That restyle ran AFTER the first paint, so every load
// briefly flashed Liberty's default colours. This module encodes the same transform as edits on the
// style-spec OBJECT, so `scripts/build-map-style.ts` can bake a finished `public/map-style.json`
// offline — the map then renders the PTV base on the very first frame, no flash.
//
// Scope: this covers only the geographic BASE (land/water/roads/rail/labels). The app's own transit
// overlays (routes, stops, vehicles, arrows, 3D buildings) are data-driven and still added at runtime
// in maps.tsx — they start empty and never contributed to the flash. The one base bit left at runtime
// is the wetland "swamp" dot fill, a canvas-generated image that can't live in static JSON; the base
// here paints wetlands flat open-land green so nothing of Liberty's pattern shows before that upgrade.
import { COLORS, MAP } from "../constants";

// Minimal structural view of a MapLibre style, enough to mutate it without pulling the browser-only
// maplibre-gl runtime into the Node build script.
type MutableLayer = {
  id: string;
  type: string;
  source?: string;
  "source-layer"?: string;
  filter?: unknown;
  minzoom?: number;
  maxzoom?: number;
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
};

export type StyleJson = {
  glyphs?: string;
  sprite?: string;
  sources: Record<string, unknown>;
  layers: MutableLayer[];
  [key: string]: unknown;
};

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

const setPaint = (layer: MutableLayer, prop: string, value: unknown) => {
  (layer.paint ??= {})[prop] = value;
};
const setLayout = (layer: MutableLayer, prop: string, value: unknown) => {
  (layer.layout ??= {})[prop] = value;
};

// Restyle Liberty's road/rail/tunnel/bridge lines to the PTV geographic base:
// • Car roads — Liberty colours them by class (motorways orange, primaries yellow) with orange
//   casings. PTV draws flat white ribbons, so recolour each fill to `road` and its casing to
//   `pavement`, and size both by PTV class weight (fill = weight, casing = weight + edge).
// • Rail — the solid rail line takes the PTV train weight; the "hatching" (railway ties) becomes
//   the PTV train dashed device. Colour is left to Liberty's grey — the PTV transit network is
//   drawn by our own overlays on top.
// Matched by id pattern so this stays correct as Liberty adds/renames its many sub-layers.
function applyRoadStyle(layers: MutableLayer[]) {
  for (const layer of layers) {
    if (layer.type !== "line") continue;
    const id = layer.id;
    if (!/^(road|bridge|tunnel)_/.test(id)) continue;
    if (/hatching/.test(id)) {
      // Railway ties: short thick dashes over the rail line (PTV train dashed device). dasharray
      // units are line-widths, so divide by the line width to keep the dash/gap ratio at any scale.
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
    // Liberty draws pedestrian footpaths ("pavements") as a dashed line, which reads
    // as dotted against the flat pavement base — make them solid.
    if (/path_pedestrian/.test(id) && !isCasing)
      setPaint(layer, "line-dasharray", [1, 0]);
  }
}

// Mutate a Liberty style object into the PTV geographic base, in place (also returned for chaining).
// Equivalent to the old runtime applyPTVBaseStyle, but as pure style-spec edits so it can be baked.
export function transformBaseStyle(style: StyleJson): StyleJson {
  const layers = style.layers;
  const byId = new Map(layers.map((l) => [l.id, l]));

  // Inject park/grass landuse fills just beneath the building layer (fall back to the end).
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
  // Waterways → PTV stream weight (colour comes from PTV_STYLE_OVERRIDES above).
  for (const id of ["waterway_tunnel", "waterway_river", "waterway_other"]) {
    const l = byId.get(id);
    if (l) setPaint(l, "line-width", MAP.stroke.stream);
  }
  applyRoadStyle(layers);
  for (const { id, size, color, transform } of TEXT_LABELS) {
    const l = byId.get(id);
    if (!l) continue;
    setPaint(l, "text-color", color);
    // No halo — Liberty adds a white halo; zero its width so the label reads as plain text.
    setPaint(l, "text-halo-width", 0);
    setLayout(l, "text-size", size);
    setLayout(l, "text-transform", transform);
  }
  for (const id of HIDDEN_LAYERS) {
    const l = byId.get(id);
    if (l) setLayout(l, "visibility", "none");
  }
  // Map labels → NetworkSans (locally-hosted SDF glyphs). Point the glyph source at our PBFs and
  // switch every text layer's font stack; layers the app adds later set [MAP.font] directly (e.g. the
  // stop labels in stops.tsx). Also zero text-letter-spacing on every base label: Liberty bakes
  // 0.1–0.2em tracking into several (place names, water names, …) tuned for its Noto stack, which
  // reads too loose under NetworkSans — reset all to its natural spacing.
  style.glyphs = MAP.glyphsUrl;
  for (const layer of layers) {
    if (layer.type !== "symbol") continue;
    setLayout(layer, "text-font", [MAP.font]);
    setLayout(layer, "text-letter-spacing", 0);
  }

  // Remove Liberty's own 3D building extrusion — the app adds its own (colour/opacity via COLORS.map)
  // at runtime.
  const b3d = layers.findIndex((l) => l.id === "building-3d");
  if (b3d >= 0) layers.splice(b3d, 1);

  // Wetlands/swamps: the PTV "Swamp" dot pattern is a canvas image added at runtime (maps.tsx), so it
  // can't live in static JSON. Paint a flat open-land base here (dropping Liberty's grass-icon
  // fill-pattern, which needs Liberty's sprite) so nothing of Liberty's wetland shows before the
  // runtime dot pattern is layered on — the end state is identical.
  const wetland = byId.get("landcover_wetland");
  if (wetland) {
    setPaint(wetland, "fill-color", COLORS.map.openLand1);
    setPaint(wetland, "fill-opacity", 1);
    if (wetland.paint) delete wetland.paint["fill-pattern"];
  }

  return style;
}
