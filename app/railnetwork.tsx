import React from "react";
import { COLORS, STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MapContext } from "./maps";
import { ZIndexLayer } from "./util";

const SOURCE = "rail-network";
const LAYER = "rail-network-line";
const LAYER_SERVICE = "rail-network-service-line";

export function RailNetwork() {
  const { map, showRailNetwork } = React.useContext(MapContext);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map) return;

    if (builtRef.current) {
      const vis = showRailNetwork ? "visible" : "none";
      map.setLayoutProperty(LAYER, "visibility", vis);
      map.setLayoutProperty(LAYER_SERVICE, "visibility", vis);
      return;
    }

    if (!showRailNetwork) return;

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/railnetwork");
        if (cancelled || builtRef.current) return;
        const geojson = await res.json();
        if (cancelled || builtRef.current) return;

        map.addSource(SOURCE, { type: "geojson", data: geojson });

        const beforeId = insertMapLayerBefore(map, ZIndexLayer.TRACK);

        // Service tracks (sidings, yards): thinner and dimmer.
        map.addLayer(
          {
            id: LAYER_SERVICE,
            type: "line",
            source: SOURCE,
            filter: ["!=", ["get", "service"], null],
            layout: { "line-join": "round", "line-cap": "round" },
            paint: {
              "line-color": COLORS.railTrack,
              "line-width": STROKE.railService,
            },
          },
          beforeId,
        );

        // Main running lines.
        map.addLayer(
          {
            id: LAYER,
            type: "line",
            source: SOURCE,
            filter: ["==", ["get", "service"], null],
            layout: { "line-join": "round", "line-cap": "round" },
            paint: {
              "line-color": COLORS.railTrack,
              "line-width": STROKE.rail,
            },
          },
          beforeId,
        );

        builtRef.current = true;
      } catch {
        // Overpass unavailable — fail silently; the layer just won't appear.
      }
    })();

    return () => {
      cancelled = true;
    };
     
  }, [map, showRailNetwork]);

  return null;
}
