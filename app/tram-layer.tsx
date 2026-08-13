import React from "react";
import { COLORS, STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { ZIndexLayer } from "./lib/z-index";
import { MapContext } from "./maps";
import { MapSettingsContext } from "./useMapSettings";

type Layout = {
  ways: {
    oneway: boolean;
    service: string | null;
    coords: [number, number][];
  }[];
  switches: [number, number][];
};

const SOURCE = SOURCES.tram;
const LAYER = LAYERS.tram.line;

export function TramLayer() {
  const { map } = React.useContext(MapContext);
  const { showTracks } = React.useContext(MapSettingsContext);
  const [loading, setLoading] = React.useState(false);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map) return;

    if (builtRef.current) {
      map.setLayoutProperty(
        LAYER,
        "visibility",
        showTracks ? "visible" : "none",
      );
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
              "line-color": COLORS.track.tram,
              "line-width": STROKE.track.tram,
            },
          },
          insertMapLayerBefore(map, ZIndexLayer.TRACK),
        );
        builtRef.current = true;
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [map, showTracks]);

  if (!map) return null;
  return null;
}
