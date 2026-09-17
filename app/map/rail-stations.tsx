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
// Station name at the hull centroid. `LABEL` shows every station's name from MAP.zoom.stopLabel in
// (browse); `LABEL_SEL` shows the selected station's name at any zoom (like a selected stop label).
const LABEL = LAYERS.railStations.label;
const LABEL_SEL = LAYERS.railStations.selectedLabel;
// The selected station's shaded hull + outline, kept visible at any zoom (the base FILL/OUTLINE have
// a minzoom) and regardless of the Stops toggle — selecting a parent stop always shows its shaded
// background. Both filtered to the selected station_id; the browse FILL excludes it (no doubled shade).
const SEL_FILL = LAYERS.railStations.selectedFill;
const SEL_OUTLINE = LAYERS.railStations.selectedOutline;
const HIDDEN_STATION = [
  "in",
  ["get", "station_id"],
  ["literal", []],
] as maplibregl.FilterSpecification;

// Rail-station grouping (PTV-style): a shaded hull with a solid outline around each multi-platform
// rail/regional station's platforms. Clicking the shaded background (not an individual platform
// circle) selects the whole station → a merged departures board. Shown from MAP.zoom.stop in, under
// the stop circles.
export function RailStations() {
  const { map, stopMap, activeFeeds } = React.useContext(MapContext);
  const { selected, setSelected } = React.useContext(SelectedContext);
  const { showStops } = React.useContext(MapSettingsContext);
  // Drives the station name's size, the same way it drives its platforms' — see the effect below.
  const compact = useCompact();

  const stations = React.useMemo(() => buildRailStations(stopMap), [stopMap]);

  // Lookup for the click handler (station_id → station), kept in a ref so the handler — registered
  // once when the layers are first added — always sees the latest stations without re-registering.
  const stationMap = React.useMemo(
    () => new Map((stations ?? []).map((c) => [c.id, c])),
    [stations],
  );
  const stationMapRef = React.useRef(stationMap);
  React.useEffect(() => {
    stationMapRef.current = stationMap;
  }, [stationMap]);

  // The station hulls as GeoJSON. Memoised on `stations`, and applied by its own effect below, so the
  // source's DATA and the source's existence are two separate concerns.
  const hullData = React.useMemo(() => {
    if (!stations) return null;
    const features = stations.flatMap((c) => {
      const pts: Pt[] = c.stops.map((s) => [
        s.stop_lon as number,
        s.stop_lat as number,
      ]);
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

  // Add the source and its layers ONCE.
  //
  // Keyed on READINESS, not on `stations`. This effect removes the source and its six layers in its
  // cleanup, so any dep that changes identity when the data changes tears the whole stack down and
  // rebuilds it — and `stations` is derived from the merged stop map, so it changed on every archive
  // toggle. Flicking the toggle rebuilt every station hull on the map for no reason. The same mistake
  // the stops source made, for the same reason; the data now lives in the effect above.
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
    // Selected station's shaded hull (no minzoom), kept at any zoom + regardless of the Stops toggle.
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
    // Selected station's outline (no fill), kept at any zoom — the base OUTLINE has a minzoom.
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
    // Station name at the hull centroid. Two layers so it shows from MAP.zoom.stopLabel in for every
    // station (browse), and at any zoom for the selected station (like a selected stop label).
    //
    // Sized by the same rule its platforms' labels are (stopCircle's `label`) — a station IS a cluster of
    // stops, so a station name in 12px beside 16px platform names would be the odd one out. It was a
    // hardcoded 12, which is also why it never quite matched the 12.5 next to it. The effect below keeps
    // it in step; this is just the first paint.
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

    // Click the shaded background → select the whole station. If a platform circle is under the
    // pointer, defer to its own click handler (a platform selection wins over the station).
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
          stopIds: station.stops.map((s) => s.stop_id),
          stops: station.stops,
        },
      });
      // Fit the station's platforms into view.
      const bounds = new maplibregl.LngLatBounds();
      for (const s of station.stops)
        bounds.extend([s.stop_lon as number, s.stop_lat as number]);
      map.fitBounds(bounds, { padding: 120, maxZoom: focusZoom() });
    };
    const onEnter = () => void (map.getCanvas().style.cursor = "pointer");
    const onLeave = () => void (map.getCanvas().style.cursor = "");
    // The name label as well as the hull. It carries the same station_id, and it is the part of a station
    // a pointer naturally lands on — but it sits in the STOP_LABEL band, above the hull, so it was
    // swallowing clicks meant for the thing it names.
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

  // Keep the source's data in step with the stations. Declared AFTER the effect that creates the source,
  // because effects run in declaration order and on the first mount this would otherwise fire against a
  // source that did not exist yet — leaving the hulls blank until something else changed.
  React.useEffect(() => {
    if (!map || !hullData) return;
    const src = map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (src) src.setData(hullData);
  }, [map, hullData]);

  // Hide the browse hulls when no rail/regional mode is visible (mirrors the stop layer's mode gate),
  // when a route (trip/vehicle) is selected — then the map shows only that route's stops, so the
  // station hulls would just clutter — or when stops are toggled off (the hull IS the parent-stop
  // visual). A bare stop or a station selection keeps its own hull via the SEL_* layers below.
  React.useEffect(() => {
    if (!map || !map.getLayer(FILL)) return;
    const routeSelected = !!(selected.trip ?? selected.vehicle);
    const visible =
      !routeSelected &&
      showStops &&
      [...RAIL_MODES].some((m) => activeFeeds?.has(m));
    // The hull, its outline and the browse name label share the same gate.
    for (const id of [FILL, OUTLINE, LABEL])
      map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    // Exclude the selected station from the browse fill so SEL_FILL (drawn at any zoom, even with
    // stops off) doesn't paint a second, darker shade over it.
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

  // Selected station's shaded hull + outline + name label → shown at any zoom (like a selected stop),
  // regardless of the Stops toggle.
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
