import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MODES } from "./lib/modes";
import { MapContext } from "./maps";
import { getRouteColors, ZIndexLayer } from "./util";

const MIN_ZOOM = 12;
const LABEL_ZOOM = 15;

const SOURCE = "stops-source";
const CIRCLE = "stops-circle";
const LABEL = "stops-label";

type Filter = Parameters<maplibregl.Map["setFilter"]>[1];
const HIDDEN: maplibregl.FilterSpecification = ["in", ["get", "stop_id"], ["literal", []]];

// MapLibre match expression: stop circle border colour by transport mode.
// Pairs are [feed (= route_type string), color] from MODES, with a grey fallback.
const MODE_COLOR_EXPR = [
  "match",
  ["get", "mode"],
  ...MODES.flatMap((m) => [m.feed, m.color]),
  "#71717a",
] as unknown as maplibregl.ExpressionSpecification;

export function Stops() {
  const { map, stopMap, routeMap, tripMap, selected, stopIdsByShape, enabledModes } = React.useContext(MapContext);
  const { trip, vehicle, stop } = selected;

  // When a vehicle is selected without an explicit trip (setSelected({ vehicle })),
  // resolve the trip from tripMap so stops highlight correctly.
  const resolvedTrip = trip ?? (vehicle?.trip?.tripId ? tripMap?.get(vehicle.trip.tripId) : undefined);

  const token = resolvedTrip ? `${resolvedTrip.trip_id}:${vehicle?.vehicle?.id ?? ""}` : null;

  const routeColor = React.useMemo(() => {
    const route = resolvedTrip && routeMap ? routeMap.get(resolvedTrip.route_id) : undefined;
    return route ? getRouteColors(route).polylineColor : null;
  }, [resolvedTrip, routeMap]);

  // Resolve stop IDs for the selected route/vehicle from shape_stops data.
  const [stored, setStored] = React.useState<{ token: string; ids: Set<string> } | null>(null);
  React.useEffect(() => {
    if (!token || !resolvedTrip) return;
    const ids = stopIdsByShape?.get(resolvedTrip.shape_id ?? "") ?? [];
    // If there's no shape-stops data for this route, leave renderIds null so
    // the browse-mode filter stays active rather than hiding all stops.
    if (ids.length === 0) return;
    setStored({ token, ids: new Set(ids) });
  }, [token, resolvedTrip, stopIdsByShape]);

  const renderIds = stored && stored.token === token ? stored.ids : null;

  // ─── Add stops source + layers once when stopMap loads ───────────────────────
  React.useEffect(() => {
    if (!map || !stopMap) return;
    if (map.getSource(SOURCE)) return;

    // One feature per (stop, mode). A stop served by several modes (e.g. a rail
    // interchange used by metro + regional) emits one feature per mode, stacked
    // at the same coordinate, so each can be filtered independently by mode.
    const features: object[] = [];
    stopMap.forEach((stop, id) => {
      if (stop.stop_lat == null || stop.stop_lon == null) return;
      if (stop.location_type === 1) return; // skip parent stations
      const modes = stop.modes && stop.modes.length > 0 ? stop.modes : stop.feed ? [stop.feed] : [""];
      for (const mode of modes) {
        features.push({
          type: "Feature",
          properties: { stop_id: id, name: stop.stop_name ?? "", mode },
          geometry: { type: "Point", coordinates: [stop.stop_lon, stop.stop_lat] },
        });
      }
    });

    map.addSource(SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features } as Parameters<maplibregl.GeoJSONSource["setData"]>[0],
    });

    map.addLayer(
      {
        id: CIRCLE,
        type: "circle",
        source: SOURCE,
        minzoom: MIN_ZOOM,
        paint: {
          "circle-color": COLORS.white,
          "circle-stroke-width": 2,
          "circle-stroke-color": MODE_COLOR_EXPR,
        },
        filter: HIDDEN,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );

    map.addLayer(
      {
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
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    return () => {
      try {
        if (map.getLayer(LABEL)) map.removeLayer(LABEL);
        if (map.getLayer(CIRCLE)) map.removeLayer(CIRCLE);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      } catch {
        // Map was already removed (e.g. during HMR) — nothing to clean up.
      }
    };
  }, [map, stopMap]);

  // ─── Sync filters/appearance with current selection ──────────────────────────
  React.useEffect(() => {
    if (!map || !map.getLayer(CIRCLE)) return;

    if (renderIds) {
      const ids = [...renderIds];
      if (ids.length > 0) {
        const filter: Filter = ["in", ["get", "stop_id"], ["literal", ids]];
        map.setFilter(CIRCLE, filter);
        map.setFilter(LABEL, filter);
        map.setPaintProperty(CIRCLE, "circle-stroke-color", routeColor);
        map.setLayerZoomRange(CIRCLE, 0, 24);
        map.setLayerZoomRange(LABEL, LABEL_ZOOM, 24);
      } else {
        map.setFilter(CIRCLE, HIDDEN);
        map.setFilter(LABEL, HIDDEN);
      }
    } else {
      // No selection: show stops whose mode is enabled, coloured by mode. A stop
      // shared across modes has one feature per mode, so it stays visible as long
      // as any of its modes is enabled.
      const modeFilter: Filter = ["in", ["get", "mode"], ["literal", [...enabledModes]]];
      map.setFilter(CIRCLE, modeFilter);
      map.setFilter(LABEL, HIDDEN);
      map.setPaintProperty(CIRCLE, "circle-stroke-color", MODE_COLOR_EXPR);
      map.setLayerZoomRange(CIRCLE, MIN_ZOOM, 24);
      map.setLayerZoomRange(LABEL, 24, 24);
    }
  }, [map, stopMap, renderIds, routeColor, enabledModes]);

  return null;
}
