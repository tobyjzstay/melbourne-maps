import type { TramTrackerDirectoryStop } from "@/app/api/tramtracker/ws3";
import { Feed } from "@/types/feed";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP, STROKE } from "../constants";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { insertMapLayerBefore } from "../lib/layer-order";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { MODES } from "../lib/modes";
import { type RenderedStops, useRenderedStops } from "../lib/rendered-stops";
import { TRAM_STOP_MAP } from "../lib/tram-stops";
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
const SELECTED_SOURCE = SOURCES.tramTrackerSelectedStop;
const SELECTED_CIRCLE = LAYERS.tramTrackerStops.selectedCircle;
const SELECTED_LABEL = LAYERS.tramTrackerStops.selectedLabel;
const SWEEP_SOURCE = SOURCES.tramSweepStops;

// A DEEPER green than the tram mode colour (#78be20), so these read as tram stops of a different kind
// rather than as the network's own. Same hollow circle as a real stop otherwise — see app/map/stops.tsx,
// PTV MSG p.167: white fill, ring a third of the diameter.
const DEBUG_GREEN = "#2e7d32";

// The name label sits below its circle, the "S" placement a GTFS stop falls back to when no route tick
// says otherwise (see app/map/stops.tsx) — there are no ticks here to place it away from. Offset is in
// EMS, so the pixel gap "half the circle plus a route stroke" has to be divided back out.
const LABEL_OFFSET = (diameter: number): [number, number] => [
  0,
  (diameter / 2 + STROKE.route) / diameter,
];

/** Whether these overlays have any stop to annotate, given what the stop layer is drawing.
 *
 *  All three of them — the TramTracker circles, the links to the GTFS stops they bridge to, and the sweep
 *  rings — describe a stop that is on screen, so they follow the stop layer rather than the toggles (see
 *  app/lib/rendered-stops.ts). `null` is the browse set, where the tram mode's own visibility decides;
 *  anything else is the narrowed set a selection publishes, and the overlays filter to it below. */
function tramStopsDrawn(
  activeFeeds: Set<string>,
  showStops: boolean,
  rendered: RenderedStops,
): boolean {
  if (rendered) return rendered.size > 0;
  return showStops && activeFeeds.has(Feed.Tram);
}

/** Layer filter for the narrowed case: only the features whose GTFS stop is one being drawn. A stop
 *  TramTracker alone serves has no id to match, so a selection drops it — it is not in the route's
 *  stop list either. */
const renderedFilter = (
  rendered: RenderedStops,
  property: string,
): maplibregl.ExpressionSpecification | null =>
  rendered ? ["in", ["get", property], ["literal", [...rendered]]] : null;

/** Where TRAMTRACKER thinks each stop is, drawn while debug mode is on.
 *
 *  Every other layer draws GTFS stops, so the two coordinate sets are never visible together — and the
 *  gap between a circle here and its GTFS counterpart is the offset the bridge spans.
 *
 *  Clicking one selects the GTFS STOP it bridges to, so the ordinary stop panel opens: same departures
 *  board, same everything. That panel already speaks TramTracker where it matters — the name comes from
 *  the TramTracker directory (see /api/tramtracker/stop-names) and the accessibility from its stop info
 *  — so there is nothing to render differently, and nothing here to keep in step with it.
 *
 *  The bridge crossed is app/lib/tram-stops.ts, the hand-corrected one the whole app uses, NOT the
 *  matcher's own output in the blob. A StopNo the bridge has no id for is drawn but inert: there is no
 *  stop to open. */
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
  // Kept so the link layer can be rebuilt when the stop map arrives, which it does after this fetch.
  const [ttStops, setTtStops] = React.useState<TramTrackerDirectoryStop[]>([]);
  // Read inside the click handler rather than captured, so a later-loading stop map still resolves
  // without rebuilding the layer (and orphaning its listeners).
  const stopMapRef = React.useRef(stopMap);
  React.useEffect(() => {
    stopMapRef.current = stopMap;
  }, [stopMap]);

  // Leaving debug mode hands the selection back to the ordinary map. A marker click selects a stop AS
  // TRAMTRACKER SEES IT — one StopNo's board, its own coordinate, its own name — and none of that is
  // reachable once the overlay is gone, so the panel would sit there showing a view of a stop the map no
  // longer draws. A bridged stop reverts to the plain GTFS selection (the merged view); a stop
  // TramTracker alone knows has no GTFS selection to revert to, so it simply stops being a debug one.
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
      // The hand-maintained bridge is the ONLY bridge crossed — app/lib/tram-stops.ts, the one the whole
      // app uses. The offline matcher's own pairing is deliberately not consulted: it is a proposal to
      // review, not a mapping to render from.
      const gtfsStopId = TRAM_STOP_MAP[properties.stopNo];
      const stop = gtfsStopId ? stopMapRef.current?.get(gtfsStopId) : undefined;
      // The clicked StopNo travels with the selection whether or not a GTFS stop was found, because it
      // is what the panel must be scoped to: a terminus like GTFS 6147 is TramTracker's 1527 AND 9013,
      // and asking by stop id merges the pair — one flag number, one board, both StopNos in the chip.
      // Clicking one marker is a question about that marker.
      //
      // With no entry in the bridge there is no `stop` at all, and the StopNo is the only identifier
      // the selection has; everything worth showing (flag number, accessibility, shelter, upcoming
      // services) answers to it either way.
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

    // The listeners live and die with each ENABLED run of this effect, not with the layer: the cleanup
    // below detaches them whenever the effect re-runs, and the layer is built only once. Re-attaching
    // here is what keeps the circles clickable after debug mode has been toggled off and on again.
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
              // The stop this one bridges to, so a selection can narrow the overlay to the stops it is
              // drawing. Empty for the TramTracker-only stops, which no selection lists.
              gtfsId: TRAM_STOP_MAP[stop.stopNo] ?? "",
              // Whether app/lib/tram-stops.ts bridges this StopNo to a GTFS stop. Drives the ring
              // colour below: an unbridged stop is one the app can say least about.
              bridged: TRAM_STOP_MAP[stop.stopNo] != null,
            },
          })),
        },
      });

      // The tie to the GTFS stop. Added BEFORE the circles so it draws beneath them — both insert at
      // the same point, so insertion order is what decides. Data is set by the effect below, once the
      // stop map has loaded and the other end of each line is known.
      map.addSource(LINK_SOURCE, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer(
        {
          id: LINK,
          type: "line",
          source: LINK_SOURCE,
          // The link ties two stop circles together, so it appears when they do and not a zoom earlier.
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
            // Grey where the bridge has no GTFS stop for this StopNo. NOT the "unknown" red: that reads
            // as SkyBus on this map, whose mode colour is red. Grey says "nothing more is known", which
            // is the claim. Those 20 stops still open, on TramTracker's data alone.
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

      // TramTracker's name for the stop, in the ordinary stop text colour — a stop label reads the same
      // everywhere on this map. The circle it belongs to is what carries the overlay's colour coding.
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

  // Follow the stop layer: the same stops, and the same zooms. A selection draws its route's stops at
  // ANY zoom (see the renderIds branch in app/map/stops.tsx), so the overlay has to drop its own minzoom
  // with it — otherwise selecting a route, which fits the whole line and lands well below the stop zoom,
  // showed the stops with nothing beside them.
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

  // One dashed line per matched stop, from TramTracker's coordinate to the GTFS stop the bridge pairs it
  // with. Separate from the effect above because the stop map loads later than the directory does, and
  // both ends have to be known before a line can be drawn.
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
        if (gtfs?.stop_lat == null || gtfs.stop_lon == null) return [];
        return [
          {
            type: "Feature" as const,
            geometry: {
              type: "LineString" as const,
              coordinates: [
                [ttStop.lon, ttStop.lat],
                [gtfs.stop_lon, gtfs.stop_lat],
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

const TRAM_COLOR =
  MODES.find((mode) => mode.feed === Feed.Tram)?.color ?? COLORS.mode.tram;

/** The selected TramTracker-ONLY stop, drawn as an ordinary tram stop.
 *
 *  Not part of the debug overlay above: these stops (/api/tramtracker/unmapped-stops) can be selected
 *  from search in any mode, and there is no GTFS feature for the stops layer to draw — so without this
 *  the map would fly to a blank stretch of road. One stop at a time, at any zoom, in the tram colour,
 *  because that is the one thing about it that isn't in doubt.
 *
 *  Style is the selected-stop style from app/map/stops.tsx: white fill, ring a third of the diameter,
 *  name below (the "S" fallback placement — a stop with no route tick to sit away from). */
export function TramTrackerSelectedStop() {
  const { map } = React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);
  const ttStop = selected.ttStop;

  React.useEffect(() => {
    if (!map) return;
    const features = ttStop
      ? [
          {
            type: "Feature" as const,
            geometry: {
              type: "Point" as const,
              coordinates: [ttStop.lon, ttStop.lat],
            },
            properties: { name: ttStop.name, stopNo: ttStop.stopNo },
          },
        ]
      : [];
    const existing = map.getSource(SELECTED_SOURCE) as
      maplibregl.GeoJSONSource | undefined;
    if (existing) {
      existing.setData({ type: "FeatureCollection", features });
      return;
    }
    map.addSource(SELECTED_SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features },
    });
    map.addLayer(
      {
        id: SELECTED_CIRCLE,
        type: "circle",
        source: SELECTED_SOURCE,
        paint: {
          "circle-color": COLORS.white,
          "circle-radius": MAP.stroke.stop.compact.radius,
          "circle-stroke-width": MAP.stroke.stop.compact.ring,
          "circle-stroke-color": TRAM_COLOR,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    map.addLayer(
      {
        id: SELECTED_LABEL,
        type: "symbol",
        source: SELECTED_SOURCE,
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
  }, [map, ttStop]);

  return null;
}

// ─── Which sweep group a stop belongs to ───────────────────────────────────────
// The fleet sweep reads boards at 383 stops, in five groups that answer different questions (see
// app/lib/tram-sweep-stops.ts and scripts/generate-tram-sweep-stops.ts). Debug mode rings each swept
// stop in its group's colour so the shape of the list is visible on the map: where the coverage is,
// where it doubles up, and which stops are carried by hand.
//
// Drawn at the GTFS stop where the bridge has one — that is where the map already draws the stop, and a
// ring somewhere else would be a ring around nothing — and at TramTracker's own coordinate for the
// stops it has no GTFS id for.
//
// One layer per group, concentric, rather than one layer coloured by group: the groups overlap heavily
// (a third of the crossovers are also origins or termini) and a single ring would have to pick a winner
// and hide the rest.
//
// The last group is the DEPOTS, which the sweep doesn't read at all — they classify a shape whose last
// stop is one of them as a depot run (see depotStopIds) — but they are the other curated list in that
// file, and a depot is exactly the sort of place a tram vanishes from the boards at.
const SWEEP_GROUPS = [
  { color: "#cf202f", key: "terminus", stops: TRAM_TERMINUS_STOPS }, // --color-safety-red
  { color: "#e35205", key: "targeted", stops: TRAM_TARGETED_STOPS }, // --color-safety-orange
  { color: "#ffd200", key: "depot", stops: [...TRAM_DEPOT_STOPS] }, // --color-safety-yellow
  { color: "#046a38", key: "origin", stops: TRAM_ORIGIN_STOPS }, // --color-safety-green
  { color: "#2c5097", key: "crossover", stops: TRAM_CROSSOVER_STOPS }, // --color-safety-blue
  { color: "#85714d", key: "cityCircle", stops: TRAM_CITY_CIRCLE_STOPS }, // --color-city-circle
] as const;

// Radii are assigned per STOP, not per group: a stop's first ring sits at RING_INNER and each further
// group it belongs to steps out by RING_STEP. Giving each group a fixed slot instead left a stop in one
// late group ringed far out from its circle, with the gap saying nothing.
const RING_STEP = 2;
const RING_INNER = 8;
const radiusProperty = (key: string) => `${key}Radius`;

/** The sweep's stop list, drawn. Debug only, and beneath the stops themselves. */
export function TramSweepRings() {
  const { activeFeeds, map, stopMap, unmappedTramStops } =
    React.useContext(MapContext);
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

    // Where each swept StopNo sits: the GTFS stop it bridges to, else TramTracker's own coordinate for
    // one of the stops with no GTFS id at all. A StopNo neither can place is dropped — there is nothing
    // to ring.
    const ttByStopNo = new Map(
      unmappedTramStops.map((stop) => [stop.stopNo, stop]),
    );
    const features = new Map<
      number,
      {
        geometry: { coordinates: [number, number]; type: "Point" };
        properties: Record<string, boolean | number | string>;
        type: "Feature";
      }
    >();
    // Rings already given to each stop, which is the slot the next one takes. The loop is group-major,
    // so the rings read outward in SWEEP_GROUPS order wherever a stop has several.
    const rings = new Map<number, number>();
    for (const group of SWEEP_GROUPS)
      for (const stopNo of group.stops) {
        let feature = features.get(stopNo);
        if (!feature) {
          const gtfsStopId = TRAM_STOP_MAP[stopNo];
          const gtfs = gtfsStopId ? stopMap?.get(gtfsStopId) : undefined;
          const ttStop = ttByStopNo.get(stopNo);
          const lat = gtfs?.stop_lat ?? ttStop?.lat;
          const lon = gtfs?.stop_lon ?? ttStop?.lon;
          if (lat == null || lon == null) continue;
          feature = {
            type: "Feature",
            geometry: { type: "Point", coordinates: [lon, lat] },
            // gtfsId so a selection can narrow the rings to the stops it is drawing, as the circles are.
            properties: { stopNo, gtfsId: gtfsStopId ?? "" },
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

    // A ring belongs to a stop, so it shows only where that stop does: the group filter, AND the
    // selection's stop list where there is one.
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
            // A ring, not a disc: the stop's own circle and its label have to stay readable inside it.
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
  }, [map, enabled, stopMap, unmappedTramStops, rendered]);

  return null;
}
