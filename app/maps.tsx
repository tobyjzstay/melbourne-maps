// @refresh reset
"use client";

import { Direction, Route, RouteType, Shape, Stop, Trip } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { FIT_PADDING, MAP, STROKE, VEHICLES } from "./constants";
import { Filters } from "./filters";
import { Information } from "./information";
import { insertMapLayerBefore } from "./lib/layer-order";
import { MODES } from "./lib/modes";
import { RailCategory } from "./lib/rail";
import { VariantKind } from "./lib/variants";
import { Navigation } from "./navigation";
import { RailNetwork } from "./railnetwork";
import { Stops } from "./stops";
import { TrackLayout } from "./tracklayout";
import {
  getMainShapes,
  getRouteColors,
  getRouteMap,
  getMarData,
  getShapeById,
  getShapesByIds,
  getSrlData,
  getStopMap,
  getTripsByIds,
  routeZOrder,
  shapeBounds,
  ShapeMeta,
  ZIndexLayer,
} from "./util";
import { Vehicles } from "./vehicles";
const CENTER = MAP.center;
const ZOOM: number = MAP.zoom.default;
const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;

// Extract the filter type from the setFilter signature.
type FilterExpr = Parameters<maplibregl.Map["setFilter"]>[1];

export type Selected = {
  stop?: Stop;
  trip?: Trip;
  vehicle?: transit_realtime.IVehiclePosition;
};

export const SelectedContext = React.createContext<{
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
}>(Object.create(null));

export const MapContext = React.createContext<{
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  tripShapeMap: Map<string, string> | null;
  stopMap: Map<string, Stop> | null;
  // Future-line phase route_id → its stop_ids in order (SRL/MAR have no GTFS
  // stop_times, so the stops layer uses this to highlight a variant's stations).
  futureStopsByRoute: Map<string, string[]>;
  hiddenIds: Set<string>;
  getVisibility: (id: string) => boolean;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  showTracks: boolean;
  setShowTracks: React.Dispatch<React.SetStateAction<boolean>>;
  railNetwork: RailCategory | null;
  setRailNetwork: React.Dispatch<React.SetStateAction<RailCategory | null>>;
  showVehicleId: boolean;
  setShowVehicleId: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleLabel: boolean;
  setShowVehicleLabel: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleType: boolean;
  setShowVehicleType: React.Dispatch<React.SetStateAction<boolean>>;
  liveShapeIds: Set<string>;
  // shape_id → variant role (main/depot/other), for suffixing route icons
  variantKinds: Map<string, VariantKind>;
  // Modes whose whole network is drawn as a single-colour overlay.
  networkModes: Set<string>;
  setNetworkModes: React.Dispatch<React.SetStateAction<Set<string>>>;
  // Which route_type strings are currently enabled (drive per-mode line visibility).
  enabledModes: Set<string>;
  setEnabledModes: React.Dispatch<React.SetStateAction<Set<string>>>;
}>(Object.create(null));

export const MarkersMapContext = React.createContext<React.RefObject<Map<string, maplibregl.Marker[]>> | null>(null);

// Mode (feed) → single overlay colour, for the "service network" view.
const MODE_COLORS = new Map(MODES.map((m) => [m.feed, m.color]));

// Mode (feed) → stacking rank (its index in MODES). Route lines stack by mode
// first (trams on top … through to interstate), matching the marker/stop order,
// then by route within a mode. Using MODES here — rather than routeZOrder alone —
// is what lets the synthetic SRL routes (absent from the RouteId enum) slot into
// their mode position (above buses, below regional rail) instead of the bottom.
const MODE_RANK = new Map(MODES.map((m, i) => [m.feed, i]));
const MODE_RANK_SCALE = 100000; // > any within-mode routeZOrder, so mode dominates

// [lon, lat] path per shape geometry, cached by reference. Shapes arrive already
// ordered by shape_pt_sequence, so this just avoids re-allocating the coordinate
// array every time the routes source is rebuilt (e.g. on each selection).
const lineCoordsCache = new WeakMap<Shape[], [number, number][]>();
function lineCoords(shapes: Shape[]): [number, number][] {
  let c = lineCoordsCache.get(shapes);
  if (!c) {
    c = shapes.map((s) => [s.shape_pt_lon, s.shape_pt_lat] as [number, number]);
    lineCoordsCache.set(shapes, c);
  }
  return c;
}

// Build the GeoJSON FeatureCollection for all route lines.
// One feature per unique (route, geometry) pair — deduplicated via the shared
// array reference that the server sends in compact dedup format.
function buildRoutesGeoJSON(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
): { type: "FeatureCollection"; features: object[] } {
  // Dedup: skip shape_ids whose route already has this geometry.
  const seenRouteGeom = new Map<string, Set<Shape[]>>();

  const features: object[] = [];
  for (const [shapeId, shapes] of shapesMap) {
    const meta = shapeMetaMap.get(shapeId);
    if (!meta) continue;
    const route = routeMap.get(meta.route_id);
    if (!route) continue;

    let seen = seenRouteGeom.get(meta.route_id);
    if (!seen) {
      seen = new Set();
      seenRouteGeom.set(meta.route_id, seen);
    }
    if (seen.has(shapes)) continue;
    seen.add(shapes);

    const { polylineColor } = getRouteColors(route);
    const isMain = meta.kind === "main";
    const feed = route.feed ?? String(route.route_type);

    const coords = lineCoords(shapes);

    if (coords.length < 2) continue;

    features.push({
      type: "Feature",
      properties: {
        shape_id: shapeId,
        route_id: meta.route_id,
        feed,
        color: polylineColor,
        trip_id: meta.trip_id,
        is_main: isMain,
        // Stack lines by mode first (matching the markers/stops), then by route
        // within the mode. MapLibre draws higher line-sort-key on top, so negate.
        sortKey: -((MODE_RANK.get(feed) ?? MODES.length) * MODE_RANK_SCALE + routeZOrder(meta.route_id)),
      },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  return { type: "FeatureCollection", features };
}

const EMPTY_GEOJSON = { type: "FeatureCollection" as const, features: [] };

function Maps() {
  const mapContainer = React.useRef<HTMLDivElement>(null);
  const [map, setMap] = React.useState<maplibregl.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({});
  const [showTracks, setShowTracks] = React.useState(false);
  const [railNetwork, setRailNetwork] = React.useState<RailCategory | null>(null);
  const [showVehicleId, setShowVehicleId] = React.useState(false);
  const [showVehicleLabel, setShowVehicleLabel] = React.useState(false);
  const [showVehicleType, setShowVehicleType] = React.useState(true);
  // Bus networks default to the service-network overlay (a single-colour map of
  // every route) rather than individual coloured lines — there are too many bus
  // routes for per-line rendering to be legible by default.
  const [networkModes, setNetworkModes] = React.useState<Set<string>>(
    () => new Set([String(RouteType.Bus), String(RouteType.RegionalBus)]),
  );
  const [enabledModes, setEnabledModes] = React.useState<Set<string>>(() => new Set(MODES.map((m) => m.feed)));

  // Initialise MapLibre once the container div is mounted.
  React.useEffect(() => {
    if (!mapContainer.current) return;
    const m = new maplibregl.Map({
      container: mapContainer.current,
      style: "https://tiles.openfreemap.org/styles/positron",
      center: [CENTER.lng, CENTER.lat],
      zoom: ZOOM,
    });
    m.on("error", (e) => console.error("[maplibre]", e.error));
    m.on("load", () => {
      // 3D buildings — inserted before the first symbol layer so place/road
      // labels from the base style remain above the extrusions.
      const firstSymbolId = m.getStyle().layers.find((l) => l.type === "symbol")?.id;
      m.addLayer(
        {
          id: "3d-buildings",
          source: "openmaptiles",
          "source-layer": "building",
          type: "fill-extrusion",
          minzoom: 14,
          paint: {
            "fill-extrusion-color": "#d4cfc9",
            "fill-extrusion-height": ["get", "render_height"],
            "fill-extrusion-base": ["get", "render_min_height"],
            "fill-extrusion-opacity": 0.7,
          },
        },
        firstSymbolId,
      );

      // Routes source — data is populated once GTFS loads.
      m.addSource("routes", { type: "geojson", data: EMPTY_GEOJSON });
      // Main route lines; visibility is controlled via setFilter.
      m.addLayer(
        {
          id: "routes-line",
          type: "line",
          source: "routes",
          layout: { "line-join": "round", "line-cap": "butt", "line-sort-key": ["get", "sortKey"] },
          paint: {
            "line-color": ["get", "color"],
            "line-width": STROKE.route,
          },
          filter: ["==", ["get", "is_main"], true],
        },
        insertMapLayerBefore(m, ZIndexLayer.POLYLINE),
      );
      // Selected route is drawn above regular lines.
      m.addLayer(
        {
          id: "selected-route",
          type: "line",
          source: "routes",
          layout: { "line-join": "round", "line-cap": "butt" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": STROKE.selected,
          },
          filter: ["==", ["get", "shape_id"], ""],
        },
        insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
      );
      setMap(m);
    });
    return () => {
      m.remove();
    };
  }, []);

  // Change cursor to pointer when hovering over a route.
  React.useEffect(() => {
    if (!map) return;
    const enter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const leave = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("mouseenter", "routes-line", enter);
    map.on("mouseleave", "routes-line", leave);
    return () => {
      map.off("mouseenter", "routes-line", enter);
      map.off("mouseleave", "routes-line", leave);
    };
  }, [map]);

  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(null);
  const [shapesMap, setShapesMap] = React.useState<Map<string, Shape[]> | null>(null);
  const [shapeMetaMap, setShapeMetaMap] = React.useState<Map<string, ShapeMeta> | null>(null);
  const [tripShapeMap, setTripShapeMap] = React.useState<Map<string, string> | null>(null);
  const [gtfsStopMap, setGtfsStopMap] = React.useState<Map<string, Stop> | null>(null);
  // Synthetic future-rail stations (SRL, Melbourne Airport Rail) merged into
  // stopMap below, plus the stop_ids each future-line phase serves in order (for
  // highlighting when one of its variants is selected).
  const [futureStops, setFutureStops] = React.useState<Stop[]>([]);
  const [futureStopsByRoute, setFutureStopsByRoute] = React.useState<Map<string, string[]>>(new Map());
  const [liveShapeIds, setLiveShapeIds] = React.useState<Set<string>>(new Set());
  // Geometry for live vehicles' actual shapes (often non-"main" variants absent
  // from the main-shapes payload). Kept separate from shapesMap so it never
  // affects route-line rendering — used only for vehicle heading + fit-bounds.
  const [liveShapeGeom, setLiveShapeGeom] = React.useState<Map<string, Shape[]>>(new Map());

  // Load GTFS data. Stops are deferred to a separate non-blocking effect so the
  // heavier 960 KB payload doesn't delay the initial render.
  React.useEffect(() => {
    // Future-rail lines (SRL, Melbourne Airport Rail) are synthetic (built from OSM,
    // not GTFS) — merge them into the same maps so they flow through the whole
    // route/variant/render pipeline as normal modes.
    Promise.all([getRouteMap(), getMainShapes(), getSrlData(), getMarData()]).then(
      ([routes, mainShapes, srl, mar]) => {
        const future = [srl, mar].filter((f) => f != null);
        const routeMap = routes ?? new Map();
        for (const f of future) for (const route of f.routes) routeMap.set(route.route_id, route);
        setRouteMap(routeMap);
        if (mainShapes) {
          const shapesMap = mainShapes.shapesMap;
          const metaMap = mainShapes.metaMap;
          for (const f of future) {
            for (const [shapeId, shapes] of f.shapesMap) shapesMap.set(shapeId, shapes);
            for (const [shapeId, meta] of f.metaMap) metaMap.set(shapeId, meta);
          }
          setShapesMap(shapesMap);
          setShapeMetaMap(metaMap);
          // Build initial trip→shape index by inverting the metadata map.
          // Representative trip_id per shape — covers most live vehicles.
          const initial = new Map<string, string>();
          for (const [shapeId, meta] of metaMap) initial.set(meta.trip_id, shapeId);
          setTripShapeMap(initial);
        }
        if (future.length) {
          setFutureStops(future.flatMap((f) => f.stops));
          setFutureStopsByRoute(new Map(future.flatMap((f) => [...f.stopsByRoute])));
        }
      },
    );
  }, []);

  // Merge the SRL stations into the GTFS stop map so they render like any other
  // stops. Separate source states, merged here, so neither load races the other.
  const stopMap = React.useMemo(() => {
    if (!gtfsStopMap) return futureStops.length ? new Map(futureStops.map((s) => [s.stop_id, s])) : null;
    if (futureStops.length === 0) return gtfsStopMap;
    const merged = new Map(gtfsStopMap);
    for (const s of futureStops) merged.set(s.stop_id, s);
    return merged;
  }, [gtfsStopMap, futureStops]);

  React.useEffect(() => {
    getStopMap().then((stops) => {
      if (stops) setGtfsStopMap(stops);
    });
  }, []);

  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const getVisibility = React.useCallback((id: string) => !hiddenIds.has(id), [hiddenIds]);

  const variantKinds = React.useMemo(() => {
    if (!shapeMetaMap) return new Map<string, VariantKind>();
    const kinds = new Map<string, VariantKind>();
    for (const [shapeId, meta] of shapeMetaMap) kinds.set(shapeId, meta.kind);
    return kinds;
  }, [shapeMetaMap]);

  // Populate (or refresh) the routes GeoJSON source whenever data changes.
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !shapeMetaMap) return;
    const source = map.getSource("routes") as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    source.setData(buildRoutesGeoJSON(routeMap, shapesMap, shapeMetaMap) as Parameters<typeof source.setData>[0]);
  }, [map, routeMap, shapesMap, shapeMetaMap]);

  // Update the routes-line filter + colour whenever visibility/network state
  // changes. Networked modes ("service network" view) render in their single mode
  // colour within this same layer — not a separate overlay — so line-sort-key
  // keeps every route line (networked or not) in one consistent mode z-order.
  React.useEffect(() => {
    if (!map || !map.getLayer("routes-line")) return;
    const filter: FilterExpr = [
      "all",
      ["==", ["get", "is_main"], true],
      ["!", ["in", ["get", "route_id"], ["literal", [...hiddenIds]]]],
      ["in", ["get", "feed"], ["literal", [...enabledModes]]],
    ] as FilterExpr;
    map.setFilter("routes-line", filter);

    const networked = [...networkModes].filter((feed) => enabledModes.has(feed));
    const colorExpr = (networked.length > 0
      ? ["match", ["get", "feed"], ...networked.flatMap((f) => [f, MODE_COLORS.get(f) ?? "#000000"]), ["get", "color"]]
      : ["get", "color"]) as unknown as maplibregl.ExpressionSpecification;
    map.setPaintProperty("routes-line", "line-color", colorExpr);
  }, [map, hiddenIds, enabledModes, networkModes]);

  // Keep the selected-route highlight in sync with the current selection.
  React.useEffect(() => {
    if (!map || !map.getLayer("selected-route")) return;
    // A selected vehicle carries no trip object — resolve its shape via the
    // vehicle's trip_id (same path as the on-demand shape fetch below), or the
    // highlight would only ever appear for route-line clicks, never vehicles.
    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const shapeId = selected.trip?.shape_id ?? (vehicleTripId ? tripShapeMap?.get(vehicleTripId) : undefined) ?? "";
    map.setFilter("selected-route", ["==", ["get", "shape_id"], shapeId] as FilterExpr);
  }, [map, selected, tripShapeMap]);

  // Refs so click handlers always see the latest data without re-registering.
  const shapeMetaMapRef = React.useRef(shapeMetaMap);
  React.useEffect(() => {
    shapeMetaMapRef.current = shapeMetaMap;
  }, [shapeMetaMap]);
  const shapesMapRef = React.useRef(shapesMap);
  React.useEffect(() => {
    shapesMapRef.current = shapesMap;
  }, [shapesMap]);
  const liveShapeGeomRef = React.useRef(liveShapeGeom);
  React.useEffect(() => {
    liveShapeGeomRef.current = liveShapeGeom;
  }, [liveShapeGeom]);

  // Track in-flight shape fetches so we don't double-fetch the same shape_id.
  const loadingShapeIdsRef = React.useRef(new Set<string>());
  const loadingLiveShapesRef = React.useRef(new Set<string>());

  // Batch-load geometry for live vehicles' shapes that aren't already available
  // (main shapes live in shapesMap). Without this, vehicles on non-"main" shape
  // variants — most trams and trains — have no geometry to infer a heading from.
  React.useEffect(() => {
    const missing = [...liveShapeIds].filter(
      (id) =>
        !shapesMapRef.current?.has(id) && !liveShapeGeomRef.current.has(id) && !loadingLiveShapesRef.current.has(id),
    );
    if (missing.length === 0) return;
    missing.forEach((id) => loadingLiveShapesRef.current.add(id));
    let cancelled = false;
    getShapesByIds(missing).then((loaded) => {
      missing.forEach((id) => loadingLiveShapesRef.current.delete(id));
      if (cancelled || loaded.size === 0) return;
      setLiveShapeGeom((prev) => {
        const next = new Map(prev);
        for (const [id, shapes] of loaded) next.set(id, shapes);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [liveShapeIds]);

  // Geometry passed to Vehicles for heading + fit-bounds: main shapes plus any
  // live variants loaded above. Rendering keeps using main-only shapesMap.
  const vehicleShapesMap = React.useMemo(() => {
    if (liveShapeGeom.size === 0) return shapesMap;
    const merged = new Map(shapesMap ?? []);
    for (const [id, shapes] of liveShapeGeom) if (!merged.has(id)) merged.set(id, shapes);
    return merged;
  }, [shapesMap, liveShapeGeom]);

  // When selection changes to a shape not yet in shapesMap, fetch it on demand
  // and fit the map to it once it arrives. If the selected vehicle's trip_id is
  // not yet in tripShapeMap, resolve it first via the trips endpoint.
  React.useEffect(() => {
    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const shapeId = selected.trip?.shape_id ?? (vehicleTripId ? tripShapeMap?.get(vehicleTripId) : undefined);

    // trip_id known but shape not resolved yet — fetch the trip to get shape_id
    if (!shapeId && vehicleTripId && tripShapeMap && !tripShapeMap.has(vehicleTripId)) {
      let cancelled = false;
      getTripsByIds([vehicleTripId]).then((trips) => {
        if (cancelled) return;
        const trip = trips[0];
        if (trip?.shape_id) {
          setTripShapeMap((prev) => {
            const next = new Map(prev ?? []);
            next.set(vehicleTripId, trip.shape_id!);
            return next;
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (
      !shapeId ||
      !shapesMapRef.current ||
      shapesMapRef.current.has(shapeId) ||
      loadingShapeIdsRef.current.has(shapeId)
    )
      return;

    let cancelled = false;
    loadingShapeIdsRef.current.add(shapeId);
    getShapeById(shapeId).then((shapes) => {
      loadingShapeIdsRef.current.delete(shapeId);
      if (cancelled || !shapes) return;
      setShapesMap((prev) => {
        if (!prev || prev.has(shapeId)) return prev;
        const next = new Map(prev);
        next.set(shapeId, shapes);
        return next;
      });
      const bounds = shapeBounds(shapes);
      if (bounds && map) map.fitBounds(bounds, { padding: FIT_PADDING });
    });
    return () => {
      cancelled = true;
    };
  }, [selected, tripShapeMap, map]);

  // Click a route line → select it and highlight it.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapLayerMouseEvent) => {
      // A stop under the cursor takes precedence — let the stops layer's own click
      // handler select it instead of selecting the route line beneath it.
      if (map.getLayer("stops-circle") && map.queryRenderedFeatures(e.point, { layers: ["stops-circle"] }).length > 0)
        return;
      const feature = e.features?.[0];
      if (!feature?.properties) return;
      const shapeId = feature.properties.shape_id as string;
      const meta = shapeMetaMapRef.current?.get(shapeId);
      if (!meta) return;
      const trip: Trip = {
        trip_id: meta.trip_id,
        route_id: meta.route_id as Trip["route_id"],
        shape_id: shapeId,
        trip_headsign: meta.headsign,
        direction_id: meta.direction as Direction,
        service_id: "",
      };
      setSelected({ trip });
      const shapes = shapesMapRef.current?.get(shapeId);
      const bounds = shapes ? shapeBounds(shapes) : null;
      if (bounds) map.fitBounds(bounds, { padding: FIT_PADDING });
    };
    map.on("click", "routes-line", handler);
    return () => {
      map.off("click", "routes-line", handler);
    };
  }, [map]);

  // Click on empty map → deselect.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapMouseEvent) => {
      const layers = ["routes-line", "stops-circle"].filter((id) => map.getLayer(id));
      const features = map.queryRenderedFeatures(e.point, { layers });
      if (features.length === 0) setSelected({});
    };
    map.on("click", handler);
    return () => {
      map.off("click", handler);
    };
  }, [map]);

  // Poll realtime vehicle positions.
  const [vehicleMap, setVehicleMap] = React.useState<Map<string, transit_realtime.IVehiclePosition>>(new Map());
  const markersMapRef = React.useRef(new Map<string, maplibregl.Marker[]>());

  // Ref so the poll callback always reads the latest tripShapeMap without being
  // a dependency (avoids restarting the interval on every trip resolution).
  const tripShapeMapRef = React.useRef(tripShapeMap);
  React.useEffect(() => {
    tripShapeMapRef.current = tripShapeMap;
  }, [tripShapeMap]);

  React.useEffect(() => {
    if (!routeMap || !shapesMap) return;

    const update = async () => {
      try {
        const response = await fetch("/api/gtfs/vehiclepositions");
        const feed: transit_realtime.IFeedMessage = await response.json();

        const newShapeIds: string[] = [];
        const unknownTripIds: string[] = [];
        feed.entity?.forEach(({ vehicle }) => {
          if (!vehicle) return;
          const tripId = vehicle.trip?.tripId;
          if (!tripId) return;
          const shapeId = tripShapeMapRef.current?.get(tripId);
          if (shapeId) newShapeIds.push(shapeId);
          else if (!tripShapeMapRef.current?.has(tripId)) unknownTripIds.push(tripId);
        });

        if (newShapeIds.length > 0) {
          setLiveShapeIds((prev) => {
            const toAdd = newShapeIds.filter((id) => !prev.has(id));
            if (toAdd.length === 0) return prev;
            return new Set([...prev, ...toAdd]);
          });
        }

        // Batch-resolve any trip_ids not yet in the cache via ?trip_id=X,Y,...
        if (unknownTripIds.length > 0) {
          getTripsByIds(unknownTripIds).then((trips) => {
            const updates: [string, string][] = [];
            for (const trip of trips) {
              if (trip.trip_id && trip.shape_id) updates.push([trip.trip_id, trip.shape_id]);
            }
            if (updates.length === 0) return;
            setTripShapeMap((prev) => {
              const next = new Map(prev ?? []);
              updates.forEach(([tid, sid]) => next.set(tid, sid));
              return next;
            });
            setLiveShapeIds((prev) => {
              const toAdd = updates.map(([, sid]) => sid).filter((id) => !prev.has(id));
              if (toAdd.length === 0) return prev;
              return new Set([...prev, ...toAdd]);
            });
          });
        }

        setVehicleMap((prev) => {
          const next = new Map(prev);
          const seen = new Set<string>();
          feed.entity?.forEach(({ vehicle }) => {
            if (!vehicle) return;
            const id = vehicle.vehicle?.id ?? vehicle.trip?.tripId;
            if (!id) return;
            next.set(id, vehicle);
            seen.add(id);
          });
          prev.forEach((_, id) => {
            if (seen.has(id)) return;
            next.delete(id);
            markersMapRef.current.get(id)?.forEach((marker) => marker.remove());
            markersMapRef.current.delete(id);
          });
          return next;
        });
      } catch {
        // transient fetch/parse errors are ignored; next poll retries
      }
    };

    update();
    const interval = setInterval(update, UPDATE_INTERVAL);
    return () => clearInterval(interval);
  }, [routeMap, shapesMap]);

  const selectedContextValue = React.useMemo(
    () => ({ selected, setSelected }),
    // setSelected is a stable React dispatcher; selected is the only real dep.

    [selected],
  );

  const mapContextValue = React.useMemo(
    () => ({
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      futureStopsByRoute,
      hiddenIds,
      getVisibility,
      setHiddenIds,
      showTracks,
      setShowTracks,
      railNetwork,
      setRailNetwork,
      showVehicleId,
      setShowVehicleId,
      showVehicleLabel,
      setShowVehicleLabel,
      showVehicleType,
      setShowVehicleType,
      liveShapeIds,
      variantKinds,
      networkModes,
      setNetworkModes,
      enabledModes,
      setEnabledModes,
    }),
    // setState dispatchers (setHiddenIds, setShowTracks, etc.) are stable — omitted from deps.

    [
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      futureStopsByRoute,
      hiddenIds,
      getVisibility,
      showTracks,
      railNetwork,
      showVehicleId,
      showVehicleLabel,
      showVehicleType,
      liveShapeIds,
      variantKinds,
      networkModes,
      enabledModes,
    ],
  );

  return (
    <div className="relative h-screen w-screen overflow-hidden">
      <SelectedContext.Provider value={selectedContextValue}>
        <MapContext.Provider value={mapContextValue}>
          <Filters />
          <RailNetwork />
          <TrackLayout />
          <Navigation />
          <Information selected={selected} />
          <Stops />
          <MarkersMapContext.Provider value={markersMapRef}>
            <div ref={mapContainer} className="absolute inset-0 z-0 h-full" />
            <Vehicles
              map={map}
              routeMap={routeMap}
              shapesMap={vehicleShapesMap}
              tripShapeMap={tripShapeMap}
              shapeMetaMap={shapeMetaMap}
              vehicleMap={vehicleMap}
              getVisibility={getVisibility}
              setSelected={setSelected}
              variantKinds={variantKinds}
            />
          </MarkersMapContext.Provider>
        </MapContext.Provider>
      </SelectedContext.Provider>
    </div>
  );
}

export default Maps;
