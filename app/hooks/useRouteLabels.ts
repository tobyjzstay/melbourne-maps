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
// How far apart the combined code labels repeat along a line (px). Larger = fewer labels.
const LABEL_SPACING = 500;

// Combined route-code labels along shared corridors: one merged label per corridor (a row of coloured
// code chips), laid out in screen space so labels that would overlap at the current zoom fuse together
// and split apart as tracks gain pixels between them. Owns the routeLabels source's data + the
// on-demand chip images (the layer itself is created in maps.tsx). The expensive corridor-geometry pass
// is cached; the cheap colour/visibility pass re-runs on toggle changes; the layout re-runs on pan/zoom.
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
  // A route/vehicle/trip is selected → the base lines are hidden, so hide their labels too.
  selectedRoute: boolean;
  shapeDetails: Map<string, ShapeRender> | null;
  shapesMap: Map<string, ShapePath> | null;
  showRouteLabels: boolean;
}) {
  // iconId → the per-corridor code specs, so the styleimagemissing handler can draw the label.
  const labelSpecsRef = React.useRef<Map<string, LabelSpec[]>>(new Map());
  // Colour-resolved, visibility-filtered corridors — the input to the screen-space label layout,
  // recomputed on colour/visibility change and re-laid-out on every pan/zoom.
  const labelItemsRef = React.useRef<LabelItem[]>([]);

  // Shared-corridor detection — the expensive geometry pass. Cached across recolours: it only
  // recomputes when the route geometry changes, not when the colour scheme is toggled.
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

  // Screen-space label layout: merge corridor labels that would overlap at the current zoom, draw
  // their images, and set the (point) label features. Called both when the inputs change and on
  // every pan/zoom — so merged labels split back apart as tracks gain pixels between them.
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
        // `routes` is JSON rather than an array because GeoJSON feature properties reaching a click
        // handler are scalars — MapLibre stringifies anything else on the way through anyway. The chips
        // are laid out left to right in this order, which is what lets a click pick one out of a merged
        // label (see the label click handler in useSelection).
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

  // Colour + visibility pass — cheap. Resolves each corridor's visible route codes to their current
  // colours (route colour, or the night / service-network override), builds the layout input, then
  // lays out once. Re-runs on a colour or visibility toggle.
  React.useEffect(() => {
    if (!map || !routeMap) return;
    const items: LabelItem[] = [];
    for (const co of corridors) {
      // Split the corridor's codes by label FAMILY into a separate item per family, so the layout only
      // ever merges labels for things that actually share the corridor: everything on rails in one,
      // everything on roads in another, trams on their own. See labelFamily.
      const byType = new Map<string, LabelItem["entries"]>();
      for (const rid of co.routeIds) {
        if (hiddenIds.has(rid)) continue; // hidden route: drop its code from the label
        if (nightMode && !NIGHT_ROUTE_IDS.has(rid)) continue;
        const route = routeMap.get(rid);
        if (!route) continue;
        const { color, textColor } = getRouteColors(route);
        const feed = route.feed ?? String(route.type);
        // Rail-replacement buses sit in the metro-train feed but aren't part of that network — exclude
        // them from the service-network colour so their chip keeps its own colour.
        const networked = networkModes.has(feed) && !isReplacementBus(route);
        const overridden = nightMode || networked;
        const bg = nightMode
          ? COLORS.night
          : networked
            ? (MODE_COLORS.get(feed) ?? color)
            : color;
        // Order key: mode first, then route within the mode — matches the line stacking.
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
    // Lowest-mode corridors first, so they seed stations (label anchor + bearing come from them).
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

  // Route-code labels visibility: the panel toggle, and hidden while a route is selected (the base lines
  // they belong to are hidden then — see useLayerVisibility).
  React.useEffect(() => {
    if (!map || !map.getLayer(LAYERS.routeLabels.code)) return;
    map.setLayoutProperty(
      LAYERS.routeLabels.code,
      "visibility",
      showRouteLabels && !selectedRoute ? "visible" : "none",
    );
  }, [map, showRouteLabels, selectedRoute]);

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
}
