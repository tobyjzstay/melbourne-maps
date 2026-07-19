import { Route } from "@/types/gtfs/route";
import { Shape } from "@/types/gtfs/shape";
import maplibregl from "maplibre-gl";
import React from "react";
import { STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MapContext } from "./maps";
import { ShapeMeta, ZIndexLayer } from "./util";

// Draws one mode's entire network as a single-colour overlay. Every route shape
// is drawn once per unique geometry — deduped by array-reference identity (the
// server sends a compact dedup format where shared geometries are the same JS
// object). Built once on first activation; subsequent toggles only flip
// visibility so we never reprocess shapes.
function buildNetworkGeoJSON(
  feed: string,
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
  routeMap: Map<string, Route>,
): { type: "FeatureCollection"; features: object[] } {
  const seenGeom = new Set<Shape[]>();
  const features: object[] = [];

  for (const [shapeId, shapes] of shapesMap) {
    if (shapes.length < 2 || seenGeom.has(shapes)) continue;

    const meta = shapeMetaMap.get(shapeId);
    if (!meta) continue;
    const route = routeMap.get(meta.route_id);
    if (!route || String(route.route_type) !== feed) continue;

    seenGeom.add(shapes);
    const coords = shapes
      .slice()
      .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
      .map((s) => [s.shape_pt_lon, s.shape_pt_lat]);

    features.push({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  return { type: "FeatureCollection", features };
}

export function ModeNetwork({ feed, color }: { feed: string; color: string }) {
  const { map, shapesMap, shapeMetaMap, routeMap, networkModes, enabledModes } = React.useContext(MapContext);
  const active = networkModes.has(feed) && enabledModes.has(feed);
  const builtRef = React.useRef(false);
  const source = `network-${feed}`;
  const layer = `network-${feed}-line`;

  React.useEffect(() => {
    if (!map || !shapesMap || !shapeMetaMap || !routeMap) return;

    if (builtRef.current) {
      map.setLayoutProperty(layer, "visibility", active ? "visible" : "none");
      return;
    }

    if (!active) return;

    const data = buildNetworkGeoJSON(feed, shapesMap, shapeMetaMap, routeMap);
    map.addSource(source, { type: "geojson", data: data as Parameters<maplibregl.GeoJSONSource["setData"]>[0] });
    map.addLayer(
      {
        id: layer,
        type: "line",
        source,
        layout: { "line-join": "round", "line-cap": "round", visibility: "visible" },
        paint: { "line-color": color, "line-opacity": 1, "line-width": STROKE.route },
      },
      insertMapLayerBefore(map, ZIndexLayer.POLYLINE),
    );
    builtRef.current = true;
  }, [map, shapesMap, shapeMetaMap, routeMap, active, feed, color, source, layer]);

  return null;
}
