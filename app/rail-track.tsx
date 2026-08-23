import type { TrackLayout } from "@/types/tramtracks";
import React from "react";
import { COLORS, STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { ZIndexLayer } from "./lib/z-index";
import { MapContext } from "./maps";
import { MapSettingsContext } from "./useMapSettings";

const SOURCE = SOURCES.railTrack;
const LAYER = LAYERS.railTrack.line;

export function RailTrack() {
  const { map } = React.useContext(MapContext);
  const { railTrack } = React.useContext(MapSettingsContext);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map) return;

    if (builtRef.current) {
      map.setLayoutProperty(
        LAYER,
        "visibility",
        railTrack ? "visible" : "none",
      );
      return;
    }

    if (!railTrack) return;

    let cancelled = false;
    (async () => {
      try {
        // The endpoint already returns drawable GeoJSON ([lng, lat] LineStrings, operational rail only) —
        // hand it straight to the source.
        const data: TrackLayout = await (
          await fetch("/api/rail-track")
        ).json();
        if (cancelled || builtRef.current) return;

        map.addSource(SOURCE, { type: "geojson", data });
        map.addLayer(
          {
            id: LAYER,
            type: "line",
            source: SOURCE,
            layout: { "line-join": "round", "line-cap": "round" },
            paint: {
              "line-color": COLORS.track.rail,
              "line-width": STROKE.track.rail,
            },
          },
          insertMapLayerBefore(map, ZIndexLayer.TRACK),
        );
        builtRef.current = true;
      } catch {
        // Rail track fetch failed — leave the layer unbuilt; a later railTrack toggle retries.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [map, railTrack]);

  return null;
}
