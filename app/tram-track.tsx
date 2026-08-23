import type { TrackLayout } from "@/types/tramtracks";
import React from "react";
import { COLORS, STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { ZIndexLayer } from "./lib/z-index";
import { MapContext } from "./maps";
import { MapSettingsContext } from "./useMapSettings";

const SOURCE = SOURCES.tramTrack;
const LAYER = LAYERS.tramTrack.line;

export function TramTrack() {
  const { map } = React.useContext(MapContext);
  const { tramTrack } = React.useContext(MapSettingsContext);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map) return;

    if (builtRef.current) {
      map.setLayoutProperty(
        LAYER,
        "visibility",
        tramTrack ? "visible" : "none",
      );
      return;
    }

    if (!tramTrack) return;

    let cancelled = false;
    (async () => {
      try {
        // The endpoint already returns drawable GeoJSON ([lng, lat] LineStrings) — hand it straight to
        // the source.
        const data: TrackLayout = await (
          await fetch("/api/tram-track")
        ).json();
        if (cancelled || builtRef.current) return;

        map.addSource(SOURCE, { type: "geojson", data });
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
      } catch {
        // Track layout fetch failed — leave the layer unbuilt; a later tramTrack toggle retries.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [map, tramTrack]);

  if (!map) return null;
  return null;
}
