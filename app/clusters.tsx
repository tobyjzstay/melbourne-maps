import { Feed } from "@/types/feed";
import { Stop } from "@/types/gtfs";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP } from "./constants";
import { bufferedHull, Pt, smoothClosed } from "./lib/hull";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MapContext, SelectedContext } from "./maps";
import { ZIndexLayer } from "./util";

const SOURCE = "rail-clusters";
const FILL = "rail-clusters-fill";
const OUTLINE = "rail-clusters-outline";

// Rail / regional-rail route types — the modes that get a station cluster (Metro + Regional train).
const RAIL_MODES = new Set<string>([Feed.Train, Feed.RegionalTrain]);

// A station cluster: the parent station's platforms, plus its display name.
type Cluster = { id: string; name: string; stops: Stop[] };

// Trim a platform stop name down to the station name as a fallback when the parent station record
// isn't in stopMap (e.g. "Southern Cross Station/Platform 1" → "Southern Cross Station").
const stationNameFrom = (name: string | undefined) => (name ?? "").split("/")[0].replace(/\s+Platform.*$/i, "").trim();

// Rail-replacement bus stops (served only by "-R" routes, named "… Rail Replacement Bus Stop") carry
// the rail station's parent_station but aren't real platforms — keep them out of the hull.
const isRailReplacementStop = (name: string | undefined) => /rail replacement bus stop/i.test(name ?? "");

// Rail-station clustering (PTV-style): a shaded hull with a dashed outline around each multi-platform
// rail/regional station's platforms. Clicking the shaded background (not an individual platform
// circle) selects the whole station → a merged departures board. Shown from MAP.zoom.stop in, under
// the stop circles.
export function RailClusters() {
  const { map, stopMap, activeFeeds } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  // Group rail/regional platforms by parent_station; keep stations with ≥2. Membership is restricted
  // to platforms that carry a rail/regional mode — i.e. exactly the stops that render as circles. A
  // parent_station also groups non-rail bays (coach/SkyBus) and mode-less records that draw no
  // circle; including those would stretch the hull over "empty" areas (e.g. Southern Cross). Rail-
  // replacement bus stops are excluded too.
  const clusters = React.useMemo(() => {
    if (!stopMap) return null;
    const groups = new Map<string, Stop[]>();
    stopMap.forEach((s) => {
      if (Number(s.location_type ?? 0) !== 0) return; // boardable stops only
      if (!s.parent_station || s.stop_lat == null || s.stop_lon == null) return;
      if (isRailReplacementStop(s.stop_name)) return;
      if (!(s.modes ?? []).some((m) => RAIL_MODES.has(m))) return;
      const list = groups.get(s.parent_station);
      if (list) list.push(s);
      else groups.set(s.parent_station, [s]);
    });
    const list: Cluster[] = [];
    for (const [id, stops] of groups) {
      if (stops.length < 2) continue;
      const name = stopMap.get(id)?.stop_name || stationNameFrom(stops[0].stop_name);
      list.push({ id, name, stops });
    }
    return list;
  }, [stopMap]);

  // Lookup for the click handler (station_id → cluster), kept in a ref so the handler — registered
  // once when the layers are first added — always sees the latest clusters without re-registering.
  const clusterMap = React.useMemo(() => new Map((clusters ?? []).map((c) => [c.id, c])), [clusters]);
  const clusterMapRef = React.useRef(clusterMap);
  React.useEffect(() => {
    clusterMapRef.current = clusterMap;
  }, [clusterMap]);

  // Add source + layers once, and keep their data in sync with the computed clusters.
  React.useEffect(() => {
    if (!map || !clusters) return;

    const features = clusters.flatMap((c) => {
      const pts: Pt[] = c.stops.map((s) => [s.stop_lon as number, s.stop_lat as number]);
      const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      const latRadius = MAP.cluster.bufferMeters / 111320;
      const lngRadius = MAP.cluster.bufferMeters / (111320 * Math.cos((lat * Math.PI) / 180));
      const ring = smoothClosed(bufferedHull(pts, lngRadius, latRadius), 2);
      if (ring.length < 4) return [];
      return [
        {
          type: "Feature" as const,
          properties: { station_id: c.id },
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
        paint: { "fill-color": COLORS.mode.train, "fill-opacity": MAP.cluster.fillOpacity },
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
          "line-dasharray": [...MAP.cluster.dash],
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );

    // Click the shaded background → select the whole station. If a platform circle is under the
    // pointer, defer to its own click handler (a platform selection wins over the cluster).
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      if (map.getLayer("stops-circle") && map.queryRenderedFeatures(e.point, { layers: ["stops-circle"] }).length > 0)
        return;
      const id = e.features?.[0]?.properties?.station_id as string | undefined;
      const cluster = id ? clusterMapRef.current.get(id) : undefined;
      if (!cluster) return;
      setSelected({
        station: { id: cluster.id, name: cluster.name, stopIds: cluster.stops.map((s) => s.stop_id), stops: cluster.stops },
      });
      // Fit the station's platforms into view.
      const bounds = new maplibregl.LngLatBounds();
      for (const s of cluster.stops) bounds.extend([s.stop_lon as number, s.stop_lat as number]);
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
        if (map.getLayer(OUTLINE)) map.removeLayer(OUTLINE);
        if (map.getLayer(FILL)) map.removeLayer(FILL);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      } catch {
        // Map already torn down (HMR) — nothing to clean up.
      }
    };
  }, [map, clusters, setSelected]);

  // Hide the clusters when no rail/regional mode is visible (mirrors the stop layer's mode gate).
  React.useEffect(() => {
    if (!map || !map.getLayer(FILL)) return;
    const visible = [...RAIL_MODES].some((m) => activeFeeds?.has(m));
    for (const id of [FILL, OUTLINE]) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  }, [map, activeFeeds, clusters]);

  return null;
}
