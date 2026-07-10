import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, STROKE } from "./constants";
import { MapContext } from "./maps";
import { getZIndex, ZIndexLayer } from "./util";

type Layout = {
  ways: {
    oneway: boolean;
    service: string | null;
    coords: [number, number][];
  }[];
  switches: [number, number][];
};

const SOURCE = "track-layout";
const LAYER = "track-layout-line";

export function TrackLayout() {
  const { map, showTracks } = React.useContext(MapContext);
  const [loading, setLoading] = React.useState(false);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map) return;

    if (builtRef.current) {
      map.setLayoutProperty(LAYER, "visibility", showTracks ? "visible" : "none");
      return;
    }

    if (!showTracks) return;

    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const data: Layout = await (await fetch("/api/tracklayout")).json();
        if (cancelled || builtRef.current) return;

        const features = data.ways.map((way) => ({
          type: "Feature" as const,
          properties: {},
          geometry: {
            type: "LineString" as const,
            // API sends [lat, lng] pairs; GeoJSON needs [lng, lat].
            coordinates: way.coords.map(([lat, lng]) => [lng, lat]),
          },
        }));

        map.addSource(SOURCE, {
          type: "geojson",
          data: { type: "FeatureCollection", features },
        });
        // Insert below tram-network and routes layers.
        map.addLayer(
          {
            id: LAYER,
            type: "line",
            source: SOURCE,
            layout: { "line-join": "round", "line-cap": "round" },
            paint: {
              "line-color": COLORS.track,
              "line-width": STROKE.track,
            },
          },
          // Insert before tram-network-line if it exists, else before routes-line.
          map.getLayer("tram-network-line") ? "tram-network-line" : "routes-line",
        );
        builtRef.current = true;
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, showTracks]);

  // Suppress unused-variable warnings; getZIndex/ZIndexLayer kept for z-ordering reference.
  void getZIndex;
  void ZIndexLayer;

  if (!map) return null;
  return null;
}
