import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, STROKE } from "./constants";
import { insertMapLayerBefore } from "./lib/layer-order";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { RailCategory, railFilter } from "./lib/rail";
import { ZIndexLayer } from "./lib/z-index";
import { MapContext } from "./maps";
import { MapSettingsContext } from "./useMapSettings";

const SOURCE = SOURCES.rail;
const LAYER = LAYERS.rail.line;
const LAYER_SERVICE = LAYERS.rail.service;

// Filters splitting the source into main running lines vs service tracks (sidings,
// yards), each ANDed with the selected category so only that category is drawn.
const mainFilter = (cat: RailCategory) =>
  [
    "all",
    railFilter(cat),
    ["==", ["get", "service"], null],
  ] as unknown as maplibregl.FilterSpecification;
const serviceFilter = (cat: RailCategory) =>
  [
    "all",
    railFilter(cat),
    ["!=", ["get", "service"], null],
  ] as unknown as maplibregl.FilterSpecification;

export function RailLayer() {
  const { map } = React.useContext(MapContext);
  const { railNetwork } = React.useContext(MapSettingsContext);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map) return;

    if (builtRef.current) {
      if (railNetwork) {
        map.setFilter(LAYER, mainFilter(railNetwork));
        map.setFilter(LAYER_SERVICE, serviceFilter(railNetwork));
      }
      const vis = railNetwork ? "visible" : "none";
      map.setLayoutProperty(LAYER, "visibility", vis);
      map.setLayoutProperty(LAYER_SERVICE, "visibility", vis);
      return;
    }

    if (!railNetwork) return; // nothing selected yet — don't fetch until first use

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
            filter: serviceFilter(railNetwork),
            layout: { "line-join": "round", "line-cap": "round" },
            paint: {
              "line-color": COLORS.track.service,
              "line-width": STROKE.track.service,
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
            filter: mainFilter(railNetwork),
            layout: { "line-join": "round", "line-cap": "round" },
            paint: {
              "line-color": COLORS.track.rail,
              "line-width": STROKE.track.rail,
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
  }, [map, railNetwork]);

  return null;
}
