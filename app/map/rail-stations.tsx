import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP } from "../constants";
import { bufferedHull, Pt, smoothClosed } from "../lib/hull";
import { insertMapLayerBefore } from "../lib/layer-order";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { buildRailStations, RAIL_MODES } from "../lib/rail-stations";
import { ZIndexLayer } from "../lib/z-index";
import { MapContext, SelectedContext } from "./maps";
import { focusZoom, useCompact } from "../hooks/useLayoutMode";
import { MapSettingsContext } from "../hooks/useMapSettings";

const SOURCE = SOURCES.railStations;
const FILL = LAYERS.railStations.fill;
const OUTLINE = LAYERS.railStations.outline;
const LABEL = LAYERS.railStations.label;
const LABEL_SEL = LAYERS.railStations.selectedLabel;
// The selected station's hull and outline, at any zoom (the base layers have a minzoom) and regardless
// of the Stops toggle. The browse FILL excludes it so it isn't shaded twice.
const SEL_FILL = LAYERS.railStations.selectedFill;
const SEL_OUTLINE = LAYERS.railStations.selectedOutline;
const HIDDEN_STATION = [
  "in",
  ["get", "station_id"],
  ["literal", []],
] as maplibregl.FilterSpecification;

// PTV-style rail station grouping: a shaded hull with an outline around each multi-platform station's
// platforms. Clicking the hull (not a platform circle) selects the station, for a merged departures
// board. Shown from MAP.zoom.stop in, under the stop circles.
export function RailStations() {
  const { map, stopMap, activeFeeds } = React.useContext(MapContext);
  const { selected, setSelected } = React.useContext(SelectedContext);
  const { showStops } = React.useContext(MapSettingsContext);
  const compact = useCompact();

  const stations = React.useMemo(() => buildRailStations(stopMap), [stopMap]);

  // In a ref so the click handler, registered once with the layers, sees the latest stations.
  const stationMap = React.useMemo(
    () => new Map((stations ?? []).map((c) => [c.id, c])),
    [stations],
  );
  const stationMapRef = React.useRef(stationMap);
  React.useEffect(() => {
    stationMapRef.current = stationMap;
  }, [stationMap]);

  // Applied by its own effect below, so the source's data and its existence are separate concerns.
  const hullData = React.useMemo(() => {
    if (!stations) return null;
    const features = stations.flatMap((c) => {
      const pts: Pt[] = c.stops.map((s) => [s.lon as number, s.lat as number]);
      const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      const latRadius = MAP.station.bufferMeters / 111320;
      const lngRadius =
        MAP.station.bufferMeters / (111320 * Math.cos((lat * Math.PI) / 180));
      const ring = smoothClosed(bufferedHull(pts, lngRadius, latRadius), 2);
      if (ring.length < 4) return [];
      return [
        {
          type: "Feature" as const,
          properties: { station_id: c.id, name: c.name },
          geometry: { type: "Polygon" as const, coordinates: [ring] },
        },
      ];
    });
    return { type: "FeatureCollection" as const, features } as Parameters<
      maplibregl.GeoJSONSource["setData"]
    >[0];
  }, [stations]);

  // Add the source and its layers once, keyed on readiness, not `stations`: the cleanup removes the
  // source and six layers, and `stations` changes identity on every archive toggle, which rebuilt every
  // hull. The data is applied by the effect below.
  const stationsReady = !!stations;
  React.useEffect(() => {
    if (!map || !stationsReady) return;
    if (map.getSource(SOURCE)) return;

    map.addSource(SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] } as Parameters<
        maplibregl.GeoJSONSource["setData"]
      >[0],
    });
    map.addLayer(
      {
        id: FILL,
        type: "fill",
        source: SOURCE,
        minzoom: MAP.zoom.stop,
        paint: {
          "fill-color": COLORS.mode.train,
          "fill-opacity": MAP.station.fillOpacity,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    map.addLayer(
      {
        id: SEL_FILL,
        type: "fill",
        source: SOURCE,
        paint: {
          "fill-color": COLORS.mode.train,
          "fill-opacity": MAP.station.fillOpacity,
        },
        filter: HIDDEN_STATION,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    map.addLayer(
      {
        id: OUTLINE,
        type: "line",
        source: SOURCE,
        minzoom: MAP.zoom.stop,
        layout: { "line-join": "round" },
        paint: {
          "line-color": COLORS.mode.train,
          "line-width": MAP.station.lineWidth,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    map.addLayer(
      {
        id: SEL_OUTLINE,
        type: "line",
        source: SOURCE,
        layout: { "line-join": "round" },
        paint: {
          "line-color": COLORS.mode.train,
          "line-width": MAP.station.lineWidth,
        },
        filter: HIDDEN_STATION,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    // Two name layers: every station from MAP.zoom.stopLabel in, and the selected one at any zoom. Sized
    // like its platforms' labels (stopCircle's `label`), since a station is a cluster of stops; the
    // density effect below keeps it in step.
    const nameLayout = {
      "text-field": ["get", "name"] as maplibregl.ExpressionSpecification,
      "text-font": [MAP.font],
      "text-size": MAP.stroke.stop.compact.label,
      "text-anchor": "center" as const,
      "text-max-width": 8,
    };
    const namePaint = { "text-color": COLORS.map.text };
    map.addLayer(
      {
        id: LABEL,
        type: "symbol",
        source: SOURCE,
        minzoom: MAP.zoom.stopLabel,
        layout: nameLayout,
        paint: namePaint,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );
    map.addLayer(
      {
        id: LABEL_SEL,
        type: "symbol",
        source: SOURCE,
        layout: nameLayout,
        paint: namePaint,
        filter: HIDDEN_STATION,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
    );

    // A platform circle under the pointer wins over the station; its own handler takes the click.
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      if (
        map.getLayer(LAYERS.stops.circle) &&
        map.queryRenderedFeatures(e.point, { layers: [LAYERS.stops.circle] })
          .length > 0
      )
        return;
      const id = e.features?.[0]?.properties?.station_id as string | undefined;
      const station = id ? stationMapRef.current.get(id) : undefined;
      if (!station) return;
      setSelected({
        station: {
          id: station.id,
          name: station.name,
          stopIds: station.stops.map((s) => s.id),
          stops: station.stops,
        },
      });
      const bounds = new maplibregl.LngLatBounds();
      for (const s of station.stops)
        bounds.extend([s.lon as number, s.lat as number]);
      map.fitBounds(bounds, { padding: 120, maxZoom: focusZoom() });
    };
    const onEnter = () => void (map.getCanvas().style.cursor = "pointer");
    const onLeave = () => void (map.getCanvas().style.cursor = "");
    // The name label too: it carries the station_id and is where a pointer lands, but sits in the
    // STOP_LABEL band above the hull, so it swallowed clicks meant for the station.
    const CLICK_LAYERS = [FILL, LABEL, LABEL_SEL];
    for (const layer of CLICK_LAYERS) {
      map.on("click", layer, onClick);
      map.on("mouseenter", layer, onEnter);
      map.on("mouseleave", layer, onLeave);
    }

    return () => {
      try {
        for (const layer of CLICK_LAYERS) {
          map.off("click", layer, onClick);
          map.off("mouseenter", layer, onEnter);
          map.off("mouseleave", layer, onLeave);
        }
        if (map.getLayer(LABEL_SEL)) map.removeLayer(LABEL_SEL);
        if (map.getLayer(LABEL)) map.removeLayer(LABEL);
        if (map.getLayer(SEL_OUTLINE)) map.removeLayer(SEL_OUTLINE);
        if (map.getLayer(OUTLINE)) map.removeLayer(OUTLINE);
        if (map.getLayer(SEL_FILL)) map.removeLayer(SEL_FILL);
        if (map.getLayer(FILL)) map.removeLayer(FILL);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      } catch {
        // Map already torn down (HMR) — nothing to clean up.
      }
    };
  }, [map, stationsReady, setSelected]);

  // Declared after the effect that creates the source: effects run in declaration order, and on first
  // mount this would otherwise fire before the source exists, leaving the hulls blank.
  React.useEffect(() => {
    if (!map || !hullData) return;
    const src = map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (src) src.setData(hullData);
  }, [map, hullData]);

  // Browse hulls hide when no rail mode is visible, when a trip/vehicle is selected (the map then shows
  // only its stops) or when stops are off. A stop or station selection keeps its hull via the SEL_*
  // layers.
  React.useEffect(() => {
    if (!map || !map.getLayer(FILL)) return;
    const routeSelected = !!(selected.trip ?? selected.vehicle);
    const visible =
      !routeSelected &&
      showStops &&
      [...RAIL_MODES].some((m) => activeFeeds?.has(m));
    for (const id of [FILL, OUTLINE, LABEL])
      map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    const selId = selected.station?.id;
    map.setFilter(
      FILL,
      selId
        ? ([
            "!=",
            ["get", "station_id"],
            selId,
          ] as maplibregl.FilterSpecification)
        : undefined,
    );
  }, [map, activeFeeds, stations, selected, showStops]);

  // ─── Station name size follows the density switch, like every stop label ─────
  React.useEffect(() => {
    if (!map || !map.getLayer(LABEL)) return;
    const { label } = compact ? MAP.stroke.stop.compact : MAP.stroke.stop.roomy;
    for (const layer of [LABEL, LABEL_SEL])
      if (map.getLayer(layer)) map.setLayoutProperty(layer, "text-size", label);
  }, [map, compact, stations]);

  // Shown at any zoom, regardless of the Stops toggle.
  React.useEffect(() => {
    if (!map || !map.getLayer(LABEL_SEL)) return;
    const id = selected.station?.id;
    const filter = id
      ? (["==", ["get", "station_id"], id] as maplibregl.FilterSpecification)
      : HIDDEN_STATION;
    map.setFilter(LABEL_SEL, filter);
    if (map.getLayer(SEL_OUTLINE)) map.setFilter(SEL_OUTLINE, filter);
    if (map.getLayer(SEL_FILL)) map.setFilter(SEL_FILL, filter);
  }, [map, selected, stations]);

  return null;
}
