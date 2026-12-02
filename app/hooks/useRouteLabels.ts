import type { Route } from "@/types/route";
import type { ShapePath } from "@/types/shape";
import { NIGHT_ROUTE_IDS } from "@/app/lib/night-routes";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP } from "../constants";
import { isReplacementBus } from "../filters/groups";
import { LabelItem, layoutLabels } from "../lib/label-layout";
import { LABEL_PR, makeLabelImage } from "../lib/map-images";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { MODE_COLORS } from "../lib/modes";
import { collectCorridorInput, routeStackOrder } from "../lib/route-geojson";
import {
  buildRouteCorridors,
  LABEL_ICON_PREFIX,
  labelFamily,
  LabelSpec,
  MAX_LABEL_SLOTS,
} from "../lib/route-labels";
import { getRouteCode, getRouteColors } from "../lib/routes";
import { BOX } from "../components/RouteIcon";
import type { ShapeRender } from "@/types/shape";

const EMPTY_GEOJSON = { type: "FeatureCollection" as const, features: [] };
// Pixels between repeats of a combined code label along a line.
const LABEL_SPACING = 500;

// Combined route-code labels along shared corridors: one label (a row of coloured code chips) per
// corridor, laid out in screen space so labels that would overlap fuse and split apart as tracks gain
// pixels between them. The layer itself is created in maps.tsx. The corridor-geometry pass is cached,
// the colour pass re-runs on toggles, and the layout on every pan/zoom.
export function useRouteLabels({
  map,
  routeMap,
  shapesMap,
  shapeDetails,
  hiddenIds,
  nightMode,
  networkModes,
  showRouteLabels,
  selectedRoute,
}: {
  hiddenIds: Set<string>;
  map: maplibregl.Map | null;
  networkModes: Set<string>;
  nightMode: boolean;
  routeMap: Map<string, Route> | null;
  // The base lines are hidden on a selection, so their labels are too.
  selectedRoute: boolean;
  shapeDetails: Map<string, ShapeRender> | null;
  shapesMap: Map<string, ShapePath> | null;
  showRouteLabels: boolean;
}) {
  // iconId → its code specs, for the styleimagemissing handler.
  const labelSpecsRef = React.useRef<Map<string, LabelSpec[]>>(new Map());
  const labelItemsRef = React.useRef<LabelItem[]>([]);

  // The expensive geometry pass, recomputed only when route geometry changes.
  const corridors = React.useMemo(
    () =>
      routeMap && shapesMap && shapeDetails
        ? buildRouteCorridors(
            collectCorridorInput(routeMap, shapesMap, shapeDetails),
            (rid) => {
              const route = routeMap.get(rid);
              return route
                ? `${getRouteCode(route) ?? ""}|${route.type}`
                : rid;
            },
          )
        : [],
    [routeMap, shapesMap, shapeDetails],
  );

  const rebuildLabels = React.useCallback(() => {
    if (!map) return;
    const labelSource = map.getSource(SOURCES.routeLabels) as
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

    // Mirrors makeLabelImage, so overlap tests use the true footprint.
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
      // Pre-generated so collision sees the real width.
      if (!map.hasImage(icon))
        map.addImage(icon, makeLabelImage(pl.specs), { pixelRatio: LABEL_PR });
      return {
        type: "Feature" as const,
        // JSON because MapLibre stringifies non-scalar feature properties on the way to a click handler.
        // The chips are laid out in this order, which is how a click picks one out of a merged label
        // (see useSelection).
        properties: {
          icon,
          rotate: pl.rotate,
          routes: JSON.stringify(pl.routeIds),
        },
        geometry: { type: "Point" as const, coordinates: [pl.lon, pl.lat] },
      };
    });
    labelSpecsRef.current = specsByIcon;
    labelSource.setData({ type: "FeatureCollection", features } as Parameters<
      typeof labelSource.setData
    >[0]);
  }, [map]);

  // The cheap pass: each corridor's visible codes in their current colours (route colour, or the night /
  // service-network override), laid out once.
  React.useEffect(() => {
    if (!map || !routeMap) return;
    const items: LabelItem[] = [];
    for (const co of corridors) {
      // One item per label family, so the layout only merges labels for things that actually share the
      // corridor: rails with rails, roads with roads, trams alone. See labelFamily.
      const byType = new Map<string, LabelItem["entries"]>();
      for (const rid of co.routeIds) {
        if (hiddenIds.has(rid)) continue;
        if (nightMode && !NIGHT_ROUTE_IDS.has(rid)) continue;
        const route = routeMap.get(rid);
        if (!route) continue;
        const { color, textColor } = getRouteColors(route);
        const feed = route.feed ?? String(route.type);
        // Rail-replacement buses sit in the metro-train feed but aren't that network: their chip keeps
        // its colour.
        const networked = networkModes.has(feed) && !isReplacementBus(route);
        const overridden = nightMode || networked;
        const bg = nightMode
          ? COLORS.night
          : networked
            ? (MODE_COLORS.get(feed) ?? color)
            : color;
        // Mode first, then route within the mode, matching the line stacking.
        const order = routeStackOrder(feed, rid);
        const entry = {
          spec: {
            code: getRouteCode(route) ?? "",
            bg,
            text: overridden ? COLORS.white : textColor,
          },
          z: order,
          routeId: rid,
        };
        const family = labelFamily(route);
        (byType.get(family) ?? byType.set(family, []).get(family)!).push(entry);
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
    // Lowest-mode corridors first, so they seed stations (label anchor and bearing come from them).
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

  React.useEffect(() => {
    if (!map) return;
    const onMoveEnd = () => rebuildLabels();
    map.on("moveend", onMoveEnd);
    return () => void map.off("moveend", onMoveEnd);
  }, [map, rebuildLabels]);

  // Hidden while a route is selected, with the base lines they belong to (see useLayerVisibility).
  React.useEffect(() => {
    if (!map || !map.getLayer(LAYERS.routeLabels.code)) return;
    map.setLayoutProperty(
      LAYERS.routeLabels.code,
      "visibility",
      showRouteLabels && !selectedRoute ? "visible" : "none",
    );
  }, [map, showRouteLabels, selectedRoute]);

  // MapLibre asks for an icon id the layer needs but hasn't got; draw that corridor's row of code chips.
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
}
