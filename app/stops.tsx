import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS } from "./constants";
import { stopsAlongShape } from "./lib/geo";
import { MapContext } from "./maps";
import { buildTimetableToGtfs, getRouteColors } from "./util";

const MIN_ZOOM = 15;
const LABEL_ZOOM = 17;

const SOURCE = "stops-source";
const CIRCLE = "stops-circle";
const LABEL = "stops-label";

type Filter = Parameters<maplibregl.Map["setFilter"]>[1];
const HIDDEN: maplibregl.FilterSpecification = ["in", ["get", "stop_id"], ["literal", []]];

export function Stops() {
  const { map, stopMap, shapesMap, routeMap, selected } = React.useContext(MapContext);
  const { trip, vehicleId, startTime, startDate } = selected;

  const routeNumber = trip && routeMap ? routeMap.get(trip.route_id)?.route_short_name : undefined;
  const headsign = trip?.trip_headsign;
  const token = trip ? `${trip.trip_id}:${vehicleId ?? ""}:${startTime ?? ""}:${startDate ?? ""}` : null;

  const routeColor = React.useMemo(() => {
    const route = trip && routeMap ? routeMap.get(trip.route_id) : undefined;
    return route ? getRouteColors(route).polylineColor : null;
  }, [trip, routeMap]);

  const ttToGtfs = React.useMemo(() => buildTimetableToGtfs(stopMap), [stopMap]);

  // Resolve which stop IDs to highlight: live run pattern (trams) or shape stops.
  const [stored, setStored] = React.useState<{ token: string; ids: Set<string> } | null>(null);
  React.useEffect(() => {
    if (!token || !routeNumber || !trip) return;
    let cancelled = false;
    const load = async () => {
      try {
        if (startTime && startDate) {
          const q = new URLSearchParams({
            route: routeNumber,
            headsign: headsign ?? "",
            start_date: startDate,
            start_time: startTime,
          });
          const { pattern } = await fetch(`/api/run-pattern?${q}`).then((r) => r.json());
          if (cancelled) return;
          if (pattern) {
            const ids = new Set<string>();
            for (const s of pattern.stops) {
              const g = ttToGtfs.get(s.stopId);
              if (g) ids.add(g);
            }
            setStored({ token, ids });
            return;
          }
          // Run-pattern returned null — fall through to geometric stops below.
          // The stop list is still correct; we just won't have time predictions.
        }
        const shapes = trip.shape_id ? shapesMap?.get(trip.shape_id) : undefined;
        const ordered = shapes && stopMap ? stopsAlongShape(shapes, stopMap) : [];
        setStored({ token, ids: new Set(ordered) });
      } catch {
        // leave prior state; token mismatch makes render fall back correctly
      }
    };
    load();
    return () => { cancelled = true; };
  }, [token, routeNumber, headsign, startTime, startDate, ttToGtfs, trip, shapesMap, stopMap]);

  const renderIds = stored && stored.token === token ? stored.ids : null;

  // ─── Add stops source + layers once when stopMap loads ───────────────────────
  // All stops go into a single GeoJSON source; MapLibre renders them as WebGL
  // circles — no DOM elements, no per-stop event listeners, viewport culling
  // handled by the GPU.
  React.useEffect(() => {
    if (!map || !stopMap) return;
    if (map.getSource(SOURCE)) return;

    const features: object[] = [];
    stopMap.forEach((stop, id) => {
      if (stop.stop_lat == null || stop.stop_lon == null) return;
      if (stop.location_type === 1) return; // skip parent stations
      features.push({
        type: "Feature",
        properties: { stop_id: id, name: stop.stop_name ?? "" },
        geometry: { type: "Point", coordinates: [stop.stop_lon, stop.stop_lat] },
      });
    });

    map.addSource(SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features } as Parameters<maplibregl.GeoJSONSource["setData"]>[0],
    });

    map.addLayer({
      id: CIRCLE,
      type: "circle",
      source: SOURCE,
      minzoom: MIN_ZOOM,
      paint: {
        "circle-radius": 4,
        "circle-color": COLORS.white,
        "circle-stroke-width": 2,
        "circle-stroke-color": "#71717a",
      },
      filter: HIDDEN,
    });

    map.addLayer({
      id: LABEL,
      type: "symbol",
      source: SOURCE,
      minzoom: LABEL_ZOOM,
      layout: {
        "text-field": ["get", "name"],
        "text-size": 11,
        "text-anchor": "top",
        "text-offset": [0, 0.5],
        "text-max-width": 8,
      },
      paint: {
        "text-color": "#e4e4e7",
        "text-halo-color": "#09090b",
        "text-halo-width": 1,
      },
      filter: HIDDEN,
    });

    return () => {
      if (map.getLayer(LABEL)) map.removeLayer(LABEL);
      if (map.getLayer(CIRCLE)) map.removeLayer(CIRCLE);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map, stopMap]);

  // ─── Sync filters/appearance with current selection ──────────────────────────
  // stopMap in deps ensures this re-runs right after the source effect adds the
  // layers (both fire in the same render when stopMap first loads).
  React.useEffect(() => {
    if (!map || !map.getLayer(CIRCLE)) return;

    if (renderIds) {
      const ids = [...renderIds];
      if (ids.length > 0) {
        const filter: Filter = ["in", ["get", "stop_id"], ["literal", ids]];
        map.setFilter(CIRCLE, filter);
        map.setFilter(LABEL, filter);
        map.setPaintProperty(CIRCLE, "circle-stroke-color", routeColor ?? COLORS.defaultTram);
        map.setLayerZoomRange(CIRCLE, 0, 24);
        map.setLayerZoomRange(LABEL, LABEL_ZOOM, 24);
      } else {
        map.setFilter(CIRCLE, HIDDEN);
        map.setFilter(LABEL, HIDDEN);
      }
    } else {
      // No selection: all stops visible at zoom ≥ MIN_ZOOM, no labels.
      map.setFilter(CIRCLE, null);
      map.setFilter(LABEL, HIDDEN);
      map.setPaintProperty(CIRCLE, "circle-stroke-color", "#71717a");
      map.setLayerZoomRange(CIRCLE, MIN_ZOOM, 24);
      map.setLayerZoomRange(LABEL, 24, 24);
    }
  }, [map, stopMap, renderIds, routeColor]);

  return null;
}
