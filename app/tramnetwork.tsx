import { Route } from "@/types/gtfs/route";
import { Shape } from "@/types/gtfs/shape";
import { Trip } from "@/types/gtfs/trip";
import maplibregl from "maplibre-gl";
import React from "react";
import { STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MapContext } from "./maps";
import { ZIndexLayer } from "./util";

// Draws one mode's entire network as a single-colour overlay. Every route shape
// is drawn once per unique geometry — deduped by array-reference identity (the
// server sends a compact dedup format where shared geometries are the same JS
// object). Built once on first activation; subsequent toggles only flip
// visibility so we never reprocess shapes.
function buildNetworkGeoJSON(
  feed: string,
  shapesMap: Map<string, Shape[]>,
  tripMap: Map<string, Trip>,
  routeMap: Map<string, Route>,
): { type: "FeatureCollection"; features: object[] } {
  const tripForShape = new Map<string, Trip>();
  tripMap.forEach((trip) => {
    if (!trip.shape_id || tripForShape.has(trip.shape_id)) return;
    tripForShape.set(trip.shape_id, trip);
  });

  const seenGeom = new Set<Shape[]>();
  const features: object[] = [];

  for (const [shapeId, shapes] of shapesMap) {
    if (shapes.length < 2 || seenGeom.has(shapes)) continue;

    const trip = tripForShape.get(shapeId);
    if (!trip) continue;
    const route = routeMap.get(trip.route_id);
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
  const { map, shapesMap, tripMap, routeMap, networkModes, enabledModes } = React.useContext(MapContext);
  const active = networkModes.has(feed) && enabledModes.has(feed);
  const builtRef = React.useRef(false);
  const source = `network-${feed}`;
  const layer = `network-${feed}-line`;

  React.useEffect(() => {
    if (!map || !shapesMap || !tripMap || !routeMap) return;

    if (builtRef.current) {
      map.setLayoutProperty(layer, "visibility", active ? "visible" : "none");
      return;
    }

    if (!active) return;

    const data = buildNetworkGeoJSON(feed, shapesMap, tripMap, routeMap);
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
  }, [map, shapesMap, tripMap, routeMap, active, feed, color, source, layer]);

  return null;
}
