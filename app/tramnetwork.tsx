import maplibregl from "maplibre-gl";
import React from "react";
import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Trip } from "@/types/trips";
import { COLORS, STROKE } from "./constants";
import { MapContext, TRAM_FEED } from "./maps";

// Draws the whole tram network as one green overlay. Every route shape is drawn
// once per unique geometry — deduped by array-reference identity (the server
// sends a compact dedup format where shared geometries are the same JS object).
// Strokes are opaque so the many remaining overlaps render seamlessly.
// Built once on first activation via a MapLibre GeoJSON source + layer.
function buildTramNetworkGeoJSON(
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
    if (!route || (route.feed ?? TRAM_FEED) !== TRAM_FEED) continue;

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

const SOURCE = "tram-network";
const LAYER = "tram-network-line";

export function TramNetwork() {
  const { map, shapesMap, tripMap, routeMap, networkModes } = React.useContext(MapContext);
  const active = networkModes.has(TRAM_FEED);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map || !shapesMap || !tripMap || !routeMap) return;

    if (builtRef.current) {
      map.setLayoutProperty(LAYER, "visibility", active ? "visible" : "none");
      return;
    }

    const data = buildTramNetworkGeoJSON(shapesMap, tripMap, routeMap);
    map.addSource(SOURCE, { type: "geojson", data: data as Parameters<maplibregl.GeoJSONSource["setData"]>[0] });
    // Insert below routes-line so individual routes render on top.
    map.addLayer(
      {
        id: LAYER,
        type: "line",
        source: SOURCE,
        layout: {
          "line-join": "round",
          "line-cap": "round",
          visibility: active ? "visible" : "none",
        },
        paint: {
          "line-color": COLORS.defaultTram,
          "line-opacity": 1,
          "line-width": STROKE.route,
        },
      },
      "routes-line",
    );
    builtRef.current = true;
  }, [map, shapesMap, tripMap, routeMap, active]);

  return null;
}
