import type { TramTrackerDirectoryStop } from "@/app/api/tramtracker/ws3";
import { Feed } from "@/types/feed";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP, STROKE } from "../constants";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { insertMapLayerBefore } from "../lib/layer-order";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { type RenderedStops, useRenderedStops } from "../lib/rendered-stops";
import { TRAM_STOP_MAP } from "../lib/tram-stops";
import { TT_STOP_PREFIX } from "../lib/stop-name";
import {
  TRAM_CROSSOVER_STOPS,
  TRAM_DEPOT_STOPS,
  TRAM_CITY_CIRCLE_STOPS,
  TRAM_ORIGIN_STOPS,
  TRAM_TERMINUS_STOPS,
  TRAM_TARGETED_STOPS,
} from "../lib/tram-sweep-stops";
import { ZIndexLayer } from "../lib/z-index";
import { MapContext, SelectedContext } from "./maps";

const SOURCE = SOURCES.tramTrackerStops;
const LINK_SOURCE = SOURCES.tramTrackerStopLinks;
const CIRCLE = LAYERS.tramTrackerStops.circle;
const LABEL = LAYERS.tramTrackerStops.label;
const LINK = LAYERS.tramTrackerStops.link;
const SWEEP_SOURCE = SOURCES.tramSweepStops;

// Deeper than the tram mode green (#78be20), so these read as a different kind of tram stop. Otherwise
// the same hollow circle as a real stop (app/map/stops.tsx, PTV MSG p.167).
const DEBUG_GREEN = "#2e7d32";

// Below the circle, the "S" placement a GTFS stop defaults to; there are no ticks here to place it
// away from. Offset is in ems, so the pixel gap is divided back out.
const LABEL_OFFSET = (diameter: number): [number, number] => [
  0,
  (diameter / 2 + STROKE.route) / diameter,
];

/** The TramTracker circles, bridge links and sweep rings all describe an on-screen stop, so they follow
 *  the stop layer rather than the toggles (see app/lib/rendered-stops.ts). `null` is the browse set,
 *  where the tram mode's visibility decides; otherwise it is a selection's narrowed set. */
function tramStopsDrawn(
  activeFeeds: Set<string>,
  showStops: boolean,
  rendered: RenderedStops,
): boolean {
  if (rendered) return rendered.size > 0;
  return showStops && activeFeeds.has(Feed.Tram);
}

/** A TramTracker-only stop has no GTFS id to match, so a selection drops it (it isn't in the route's
 *  stop list either). */
const renderedFilter = (
  rendered: RenderedStops,
  property: string,
): maplibregl.ExpressionSpecification | null =>
  rendered ? ["in", ["get", property], ["literal", [...rendered]]] : null;

/** Debug mode: where TramTracker thinks each stop is. The gap to its GTFS counterpart is the offset the
 *  bridge spans.
 *
 *  A click selects the GTFS stop it bridges to (via app/lib/tram-stops.ts, the hand-corrected bridge,
 *  not the matcher's blob), so the ordinary stop panel opens. A StopNo with no GTFS id still opens, on
 *  TramTracker's data alone. */
export function TramTrackerStops() {
  const { activeFeeds, map, stopMap } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);
  const { debugMode, showStops } = React.useContext(MapSettingsContext);
  const rendered = useRenderedStops();
  const enabled =
    process.env.NODE_ENV === "development" &&
    debugMode &&
    tramStopsDrawn(activeFeeds, showStops, rendered);
  const builtRef = React.useRef(false);
  // The link layer is rebuilt when the stop map arrives, which is after this fetch.
  const [ttStops, setTtStops] = React.useState<TramTrackerDirectoryStop[]>([]);
  // Read in the click handler, so a later-loading stop map resolves without rebuilding the layer (and
  // orphaning its listeners).
  const stopMapRef = React.useRef(stopMap);
  React.useEffect(() => {
    stopMapRef.current = stopMap;
  }, [stopMap]);

  // Leaving debug mode: a TramTracker-view selection (one StopNo's board, coordinate and name) describes
  // a stop the map no longer draws. A bridged stop reverts to the plain GTFS selection; a
  // TramTracker-only one just stops being a debug selection.
  React.useEffect(() => {
    if (enabled) return;
    setSelected((previous) =>
      !previous.ttDebug
        ? previous
        : previous.stop
          ? { stop: previous.stop }
          : { ...previous, ttDebug: false },
    );
  }, [enabled, setSelected]);

  React.useEffect(() => {
    if (!map) return;

    let cancelled = false;

    const onEnter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const onLeave = () => {
      map.getCanvas().style.cursor = "";
    };
    const onClick = (event: maplibregl.MapLayerMouseEvent) => {
      const properties = event.features?.[0]?.properties as
        { lat: number; lon: number; name: string; stopNo: number } | undefined;
      if (!properties) return;
      // The hand-maintained bridge only; the offline matcher's pairing is a proposal to review, not a
      // mapping to render from.
      const gtfsStopId = TRAM_STOP_MAP[properties.stopNo];
      const stop = gtfsStopId ? stopMapRef.current?.get(gtfsStopId) : undefined;
      // The clicked StopNo scopes the panel: a terminus like GTFS 6147 is TramTracker's 1527 and 9013,
      // and asking by stop id merges the pair. Without a bridge entry it is the only identifier.
      const ttStop = {
        lat: properties.lat,
        lon: properties.lon,
        name: properties.name,
        stopNo: properties.stopNo,
      };
      setSelected(
        stop ? { stop, ttDebug: true, ttStop } : { ttDebug: true, ttStop },
      );
    };

    // Listeners are attached per enabled run of this effect (the cleanup detaches them), while the layer
    // is built once; re-attaching keeps the circles clickable after debug mode is toggled off and on.
    const attach = () => {
      map.on("click", CIRCLE, onClick);
      map.on("mouseenter", CIRCLE, onEnter);
      map.on("mouseleave", CIRCLE, onLeave);
    };

    if (builtRef.current) {
      for (const layer of [CIRCLE, LABEL, LINK])
        map.setLayoutProperty(
          layer,
          "visibility",
          enabled ? "visible" : "none",
        );
      if (enabled) attach();
      return () => {
        map.off("click", CIRCLE, onClick);
        map.off("mouseenter", CIRCLE, onEnter);
        map.off("mouseleave", CIRCLE, onLeave);
        // A hidden layer fires no mouseleave, so the pointer cursor would stick from the last hover.
        map.getCanvas().style.cursor = "";
      };
    }
    if (!enabled) return;

    (async () => {
      const stops: TramTrackerDirectoryStop[] = await (
        await fetch("/api/tramtracker/stops")
      ).json();
      if (cancelled || builtRef.current) return;
      setTtStops(stops);

      map.addSource(SOURCE, {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: stops.map((stop) => ({
            type: "Feature" as const,
            geometry: {
              type: "Point" as const,
              coordinates: [stop.lon, stop.lat],
            },
            properties: {
              stopNo: stop.stopNo,
              name: stop.name,
              lat: stop.lat,
              lon: stop.lon,
              // Lets a selection narrow the overlay; empty for TramTracker-only stops.
              gtfsId: TRAM_STOP_MAP[stop.stopNo] ?? "",
              // Drives the ring colour: an unbridged stop is the one the app can say least about.
              bridged: TRAM_STOP_MAP[stop.stopNo] != null,
            },
          })),
        },
      });

      // Added before the circles so it draws beneath them (both insert at the same point). Data is set by
      // the effect below once the stop map has loaded.
      map.addSource(LINK_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer(
        {
          id: LINK,
          type: "line",
          source: LINK_SOURCE,
          minzoom: MAP.zoom.stop,
          paint: {
            "line-color": DEBUG_GREEN,
            "line-width": 1.5,
            "line-dasharray": [2, 2],
            "line-opacity": 0.8,
          },
        },
        insertMapLayerBefore(map, ZIndexLayer.STOP),
      );

      map.addLayer(
        {
          id: CIRCLE,
          type: "circle",
          source: SOURCE,
          minzoom: MAP.zoom.stop,
          paint: {
            "circle-color": COLORS.white,
            "circle-radius": MAP.stroke.stop.compact.radius,
            "circle-stroke-width": MAP.stroke.stop.compact.ring,
            // Grey, not the "unknown" red, which reads as SkyBus here. These 20 stops still open, on
            // TramTracker's data alone.
            "circle-stroke-color": [
              "case",
              ["get", "bridged"],
              DEBUG_GREEN,
              COLORS.muted,
            ],
          },
        },
        insertMapLayerBefore(map, ZIndexLayer.STOP),
      );

      // The ordinary stop text colour; the circle carries the overlay's colour coding.
      map.addLayer(
        {
          id: LABEL,
          type: "symbol",
          source: SOURCE,
          minzoom: MAP.zoom.stopLabel,
          layout: {
            "text-field": ["get", "name"],
            "text-font": [MAP.font],
            "text-size": MAP.stroke.stop.compact.label,
            "text-anchor": "top",
            "text-offset": LABEL_OFFSET(MAP.stroke.stop.compact.diameter),
            "text-max-width": 8,
          },
          paint: { "text-color": COLORS.map.text },
        },
        insertMapLayerBefore(map, ZIndexLayer.STOP_LABEL),
      );

      attach();
      builtRef.current = true;
    })();

    return () => {
      cancelled = true;
      map.off("click", CIRCLE, onClick);
      map.off("mouseenter", CIRCLE, onEnter);
      map.off("mouseleave", CIRCLE, onLeave);
    };
  }, [map, enabled, setSelected]);

  // A selection draws its route's stops at any zoom (the renderIds branch in app/map/stops.tsx), so the
  // overlay drops its minzoom too, or a fitted route showed its stops with nothing beside them.
  React.useEffect(() => {
    if (!map?.getLayer(CIRCLE)) return;
    const filter = renderedFilter(rendered, "gtfsId");
    for (const layer of [CIRCLE, LABEL, LINK]) map.setFilter(layer, filter);
    map.setLayerZoomRange(CIRCLE, rendered ? 0 : MAP.zoom.stop, 24);
    map.setLayerZoomRange(LINK, rendered ? 0 : MAP.zoom.stop, 24);
    map.setLayerZoomRange(
      LABEL,
      rendered ? MAP.zoom.stop : MAP.zoom.stopLabel,
      24,
    );
  }, [map, rendered, ttStops]);

  // A dashed line from each TramTracker coordinate to its bridged GTFS stop. Separate from the effect
  // above because the stop map loads after the directory.
  React.useEffect(() => {
    if (!map || !ttStops.length) return;
    const source = map.getSource(LINK_SOURCE) as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    source.setData({
      type: "FeatureCollection",
      features: ttStops.flatMap((ttStop) => {
        const gtfsStopId = TRAM_STOP_MAP[ttStop.stopNo];
        const gtfs = gtfsStopId ? stopMap?.get(gtfsStopId) : undefined;
        if (gtfs?.lat == null || gtfs.lon == null) return [];
        return [
          {
            type: "Feature" as const,
            geometry: {
              type: "LineString" as const,
              coordinates: [
                [ttStop.lon, ttStop.lat],
                [gtfs.lon, gtfs.lat],
              ],
            },
            properties: { gtfsId: gtfsStopId },
          },
        ];
      }),
    });
  }, [map, ttStops, stopMap, enabled]);

  return null;
}

// ─── Which sweep group a stop belongs to ───────────────────────────────────────
// The sweep reads boards at 383 stops in five groups (app/lib/tram-sweep-stops.ts,
// scripts/generate-tram-sweep-stops.ts); debug mode rings each in its group's colour, at the GTFS stop
// where bridged, else at TramTracker's coordinate. One concentric layer per group because they overlap
// heavily (a third of crossovers are also origins or termini).
//
// Depots aren't swept (they classify depot runs, see depotStopIds) but are the file's other curated list,
// and a place trams vanish from the boards.
const SWEEP_GROUPS = [
  { color: "#cf202f", key: "terminus", stops: TRAM_TERMINUS_STOPS }, // --color-safety-red
  { color: "#e35205", key: "targeted", stops: TRAM_TARGETED_STOPS }, // --color-safety-orange
  { color: "#ffd200", key: "depot", stops: [...TRAM_DEPOT_STOPS] }, // --color-safety-yellow
  { color: "#046a38", key: "origin", stops: TRAM_ORIGIN_STOPS }, // --color-safety-green
  { color: "#2c5097", key: "crossover", stops: TRAM_CROSSOVER_STOPS }, // --color-safety-blue
  { color: "#85714d", key: "cityCircle", stops: TRAM_CITY_CIRCLE_STOPS }, // --color-city-circle
] as const;

// Radii are per stop, not per group: a stop's first ring is at RING_INNER and each further group steps
// out by RING_STEP. Fixed per-group slots ringed a stop in one late group far from its circle.
const RING_STEP = 2;
const RING_INNER = 8;
const radiusProperty = (key: string) => `${key}Radius`;

/** Debug only, beneath the stops. */
export function TramSweepRings() {
  const { activeFeeds, map, stopMap } = React.useContext(MapContext);
  const { debugMode, showStops } = React.useContext(MapSettingsContext);
  const rendered = useRenderedStops();
  const enabled =
    process.env.NODE_ENV === "development" &&
    debugMode &&
    tramStopsDrawn(activeFeeds, showStops, rendered);
  const builtRef = React.useRef(false);

  React.useEffect(() => {
    if (!map) return;
    if (builtRef.current)
      for (const group of SWEEP_GROUPS)
        map.setLayoutProperty(
          LAYERS.tramSweepStops[group.key],
          "visibility",
          enabled ? "visible" : "none",
        );
    if (!enabled) return;

    // The bridged GTFS stop, else the ingest-minted TramTracker-only stop (`tt:1297`); both are in the
    // stop map. A StopNo neither places is dropped.
    const features = new Map<
      number,
      {
        geometry: { coordinates: [number, number]; type: "Point" };
        properties: Record<string, boolean | number | string>;
        type: "Feature";
      }
    >();
    // Rings already given to each stop: the slot the next one takes. Group-major, so rings read outward
    // in SWEEP_GROUPS order.
    const rings = new Map<number, number>();
    for (const group of SWEEP_GROUPS)
      for (const stopNo of group.stops) {
        let feature = features.get(stopNo);
        if (!feature) {
          const stop = stopMap?.get(
            TRAM_STOP_MAP[stopNo] ?? `${TT_STOP_PREFIX}${stopNo}`,
          );
          const lat = stop?.lat;
          const lon = stop?.lon;
          if (lat == null || lon == null) continue;
          feature = {
            type: "Feature",
            geometry: { type: "Point", coordinates: [lon, lat] },
            properties: { stopNo, gtfsId: stop?.id ?? "" },
          };
          features.set(stopNo, feature);
        }
        const slot = rings.get(stopNo) ?? 0;
        rings.set(stopNo, slot + 1);
        feature.properties[group.key] = true;
        feature.properties[radiusProperty(group.key)] =
          RING_INNER + slot * RING_STEP;
      }
    const data = {
      type: "FeatureCollection" as const,
      features: [...features.values()],
    };

    // The group filter, and the selection's stop list where there is one.
    const narrowed = renderedFilter(rendered, "gtfsId");
    const groupFilter = (key: string): maplibregl.ExpressionSpecification =>
      narrowed
        ? ["all", ["==", ["get", key], true], narrowed]
        : ["==", ["get", key], true];

    const existing = map.getSource(SWEEP_SOURCE) as
      maplibregl.GeoJSONSource | undefined;
    if (existing) {
      existing.setData(data);
      for (const group of SWEEP_GROUPS) {
        map.setFilter(LAYERS.tramSweepStops[group.key], groupFilter(group.key));
        map.setLayerZoomRange(
          LAYERS.tramSweepStops[group.key],
          rendered ? 0 : MAP.zoom.stop,
          24,
        );
      }
      return;
    }
    map.addSource(SWEEP_SOURCE, { type: "geojson", data });
    for (const group of SWEEP_GROUPS) {
      map.addLayer(
        {
          id: LAYERS.tramSweepStops[group.key],
          type: "circle",
          source: SWEEP_SOURCE,
          filter: groupFilter(group.key),
          paint: {
            // A ring, not a disc, so the stop's circle and label stay readable inside it.
            "circle-opacity": 0,
            "circle-radius": ["get", radiusProperty(group.key)],
            "circle-stroke-width": 2,
            "circle-stroke-color": group.color,
          },
        },
        insertMapLayerBefore(map, ZIndexLayer.STOP),
      );
    }
    for (const group of SWEEP_GROUPS)
      map.setLayerZoomRange(
        LAYERS.tramSweepStops[group.key],
        rendered ? 0 : MAP.zoom.stop,
        24,
      );
    builtRef.current = true;
  }, [map, enabled, stopMap, rendered]);

  return null;
}
