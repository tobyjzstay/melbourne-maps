import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP } from "./constants";
import { bufferedHull, Pt, smoothClosed } from "./lib/hull";
import { insertMapLayerBefore } from "./lib/layer-order";
import { buildRailClusters, RAIL_MODES } from "./lib/rail-clusters";
import { MapContext, SelectedContext } from "./maps";
import { ZIndexLayer } from "./lib/z-index";

const SOURCE = "rail-clusters";
const FILL = "rail-clusters-fill";
const OUTLINE = "rail-clusters-outline";
// Station name at the hull centroid. `LABEL` shows every cluster's name from MAP.zoom.stopLabel in
// (browse); `LABEL_SEL` shows the selected station's name at any zoom (like a selected stop label).
const LABEL = "rail-clusters-label";
const LABEL_SEL = "rail-clusters-label-selected";
// The selected station's outline, kept visible at any zoom (the base OUTLINE has a minzoom).
// No fill — the selection isn't re-shaded, just outlined. Filtered to the selected station_id.
const SEL_OUTLINE = "rail-clusters-selected-outline";
const HIDDEN_STATION = [
  "in",
  ["get", "station_id"],
  ["literal", []],
] as maplibregl.FilterSpecification;

// Rail-station clustering (PTV-style): a shaded hull with a solid outline around each multi-platform
// rail/regional station's platforms. Clicking the shaded background (not an individual platform
// circle) selects the whole station → a merged departures board. Shown from MAP.zoom.stop in, under
// the stop circles.
export function RailClusters() {
  const { map, stopMap, activeFeeds } = React.useContext(MapContext);
  const { selected, setSelected } = React.useContext(SelectedContext);

  const clusters = React.useMemo(() => buildRailClusters(stopMap), [stopMap]);

  // Lookup for the click handler (station_id → cluster), kept in a ref so the handler — registered
  // once when the layers are first added — always sees the latest clusters without re-registering.
  const clusterMap = React.useMemo(
    () => new Map((clusters ?? []).map((c) => [c.id, c])),
    [clusters],
  );
  const clusterMapRef = React.useRef(clusterMap);
  React.useEffect(() => {
    clusterMapRef.current = clusterMap;
  }, [clusterMap]);

  // Add source + layers once, and keep their data in sync with the computed clusters.
  React.useEffect(() => {
    if (!map || !clusters) return;

    const features = clusters.flatMap((c) => {
      const pts: Pt[] = c.stops.map((s) => [
        s.stop_lon as number,
        s.stop_lat as number,
      ]);
      const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      const latRadius = MAP.cluster.bufferMeters / 111320;
      const lngRadius =
        MAP.cluster.bufferMeters / (111320 * Math.cos((lat * Math.PI) / 180));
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
    const data = { type: "FeatureCollection" as const, features } as Parameters<
      maplibregl.GeoJSONSource["setData"]
    >[0];

    const src = map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(data);
      return;
    }

    map.addSource(SOURCE, { type: "geojson", data });
    map.addLayer(
      {
        id: FILL,
        type: "fill",
        source: SOURCE,
        minzoom: MAP.zoom.stop,
        paint: {
          "fill-color": COLORS.mode.train,
          "fill-opacity": MAP.cluster.fillOpacity,
        },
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
          "line-width": MAP.cluster.lineWidth,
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
          "line-width": MAP.cluster.lineWidth,
        },
        filter: HIDDEN_STATION,
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    // Station name at the hull centroid. Two layers so it shows from MAP.zoom.stopLabel in for every
    // cluster (browse), and at any zoom for the selected station (like a selected stop label).
    const nameLayout = {
      "text-field": ["get", "name"] as maplibregl.ExpressionSpecification,
      "text-font": [MAP.font],
      "text-size": 12,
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
    // pointer, defer to its own click handler (a platform selection wins over the cluster).
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      if (
        map.getLayer("stops-circle") &&
        map.queryRenderedFeatures(e.point, { layers: ["stops-circle"] })
          .length > 0
      )
        return;
      const id = e.features?.[0]?.properties?.station_id as string | undefined;
      const cluster = id ? clusterMapRef.current.get(id) : undefined;
      if (!cluster) return;
      setSelected({
        station: {
          id: cluster.id,
          name: cluster.name,
          stopIds: cluster.stops.map((s) => s.stop_id),
          stops: cluster.stops,
        },
      });
      // Fit the station's platforms into view.
      const bounds = new maplibregl.LngLatBounds();
      for (const s of cluster.stops)
        bounds.extend([s.stop_lon as number, s.stop_lat as number]);
      map.fitBounds(bounds, { padding: 120, maxZoom: 17 });
    };
    const onEnter = () => void (map.getCanvas().style.cursor = "pointer");
    const onLeave = () => void (map.getCanvas().style.cursor = "");
    map.on("click", FILL, onClick);
    map.on("mouseenter", FILL, onEnter);
    map.on("mouseleave", FILL, onLeave);

    return () => {
      try {
        map.off("click", FILL, onClick);
        map.off("mouseenter", FILL, onEnter);
        map.off("mouseleave", FILL, onLeave);
        if (map.getLayer(LABEL_SEL)) map.removeLayer(LABEL_SEL);
        if (map.getLayer(LABEL)) map.removeLayer(LABEL);
        if (map.getLayer(SEL_OUTLINE)) map.removeLayer(SEL_OUTLINE);
        if (map.getLayer(OUTLINE)) map.removeLayer(OUTLINE);
        if (map.getLayer(FILL)) map.removeLayer(FILL);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      } catch {
        // Map already torn down (HMR) — nothing to clean up.
      }
    };
  }, [map, clusters, setSelected]);

  // Hide the clusters when no rail/regional mode is visible (mirrors the stop layer's mode gate), or
  // when a route (trip/vehicle) is selected — then the map shows only that route's stops, so the
  // station hulls would just clutter. (A bare stop or a station selection keeps them.)
  React.useEffect(() => {
    if (!map || !map.getLayer(FILL)) return;
    const routeSelected = !!(selected.trip ?? selected.vehicle);
    const visible =
      !routeSelected && [...RAIL_MODES].some((m) => activeFeeds?.has(m));
    // The hull, its outline and the browse name label share the same gate.
    for (const id of [FILL, OUTLINE, LABEL])
      map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  }, [map, activeFeeds, clusters, selected]);

  // Selected station's outline + name label → shown at any zoom (like a selected stop).
  React.useEffect(() => {
    if (!map || !map.getLayer(LABEL_SEL)) return;
    const id = selected.station?.id;
    const filter = id
      ? (["==", ["get", "station_id"], id] as maplibregl.FilterSpecification)
      : HIDDEN_STATION;
    map.setFilter(LABEL_SEL, filter);
    if (map.getLayer(SEL_OUTLINE)) map.setFilter(SEL_OUTLINE, filter);
  }, [map, selected, clusters]);

  return null;
}
