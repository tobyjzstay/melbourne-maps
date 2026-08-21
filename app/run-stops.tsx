import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP } from "./constants";
import { useRunPattern } from "./information/hooks";
import { insertMapLayerBefore } from "./lib/layer-order";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { getRouteColors } from "./lib/routes";
import { ZIndexLayer } from "./lib/z-index";
import { MapContext, SelectedContext } from "./maps";

const SOURCE = SOURCES.runStops;
const CIRCLE = LAYERS.runStops.circle;
const LABEL = LAYERS.runStops.label;
const EMPTY = { type: "FeatureCollection" as const, features: [] };

// The stops of a selected vehicle's LIVE PTV run, plotted at PTV's own coordinates. This is the fallback
// for an added / real-time-only ("vpt") run that isn't in the static GTFS: it has no GTFS shape or
// stop_times (so app/stops.tsx draws nothing), but PTV's Timetable API still knows the run's stopping
// pattern. We render those stops directly from PTV's lat/lon — no bridging PTV stop ids to GTFS stops,
// so nothing is guessed; the positions are PTV's source of truth. A normal (GTFS-resolved) vehicle keeps
// using the GTFS stop circles instead.
export function RunStops() {
  const { map, tripShapeMap, routeMap } = React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);

  const v = selected.vehicle;
  const tripId = v?.trip?.tripId ?? undefined;
  // Only when the vehicle's live trip has NO static GTFS shape (an added/"vpt" run) — otherwise the
  // GTFS Stops layer already draws its stops and this would double them up.
  const noGtfs = !!v && !!tripId && !tripShapeMap?.has(tripId);
  const { pattern } = useRunPattern(
    noGtfs ? tripId : null,
    v?.trip?.startDate,
    v?.vehicle?.id,
    v?.trip?.routeId,
    v?.trip?.startTime,
  );

  const routeId = v?.trip?.routeId;
  const color = React.useMemo(() => {
    const route = routeId && routeMap ? routeMap.get(routeId) : undefined;
    return route ? getRouteColors(route).color : COLORS.unknownRoute;
  }, [routeId, routeMap]);

  // Add the source + layers once (like the GTFS stop circles, but with no minzoom — a selected run's
  // stops show at any zoom, matching the selected-stop behaviour).
  React.useEffect(() => {
    if (!map || map.getSource(SOURCE)) return;
    map.addSource(SOURCE, { type: "geojson", data: EMPTY });
    map.addLayer(
      {
        id: CIRCLE,
        type: "circle",
        source: SOURCE,
        paint: {
          "circle-color": COLORS.white,
          "circle-radius": MAP.stroke.stop.fill / 2,
          "circle-stroke-width": MAP.stroke.stop.ring,
          "circle-stroke-color": COLORS.unknownRoute,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    map.addLayer(
      {
        id: LABEL,
        type: "symbol",
        source: SOURCE,
        minzoom: MAP.zoom.stopLabel,
        layout: {
          "text-field": ["get", "name"] as maplibregl.ExpressionSpecification,
          "text-font": [MAP.font],
          "text-size": 11,
          "text-anchor": "left",
          "text-offset": [0.6, 0],
          "text-max-width": 8,
        },
        paint: {
          "text-color": COLORS.map.text,
          "text-halo-color": COLORS.white,
          "text-halo-width": 1.2,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );
    return () => {
      try {
        if (map.getLayer(LABEL)) map.removeLayer(LABEL);
        if (map.getLayer(CIRCLE)) map.removeLayer(CIRCLE);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      } catch {
        // Map already torn down (HMR) — nothing to clean up.
      }
    };
  }, [map]);

  // Feed the run's stops (PTV coordinates) into the source; recolour the ring to the route.
  React.useEffect(() => {
    const src = map?.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const stops = noGtfs ? (pattern?.stops ?? []) : [];
    src.setData({
      type: "FeatureCollection",
      features: stops
        .filter((s) => s.lat != null && s.lon != null)
        .map((s) => ({
          type: "Feature" as const,
          properties: { name: s.stopName },
          geometry: { type: "Point" as const, coordinates: [s.lon!, s.lat!] },
        })),
    });
    if (map?.getLayer(CIRCLE))
      map.setPaintProperty(CIRCLE, "circle-stroke-color", color);
  }, [map, noGtfs, pattern, color]);

  return null;
}
