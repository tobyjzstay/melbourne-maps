// @refresh reset
"use client";

import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { ModeInfo } from "@/types/modes";
import { Route } from "@/types/route";
import { Shape } from "@/types/shape";
import { Stop } from "@/types/stop";
import { Trip } from "@/types/trip";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP, STROKE, VEHICLES } from "./constants";
import { Filters } from "./filters";
import { Information } from "./information";
import { MODES, TRAM_FEED } from "./lib/modes";
import { buildVariantKinds, VariantKind, variantSuffix } from "./lib/variants";
import { Navigation } from "./navigation";
import { Stops } from "./stops";
import { TrackLayout } from "./tracklayout";
import { ModeNetwork } from "./tramnetwork";
import {
  getActiveShapeIds,
  getRouteColors,
  getRouteMap,
  getShapeMap,
  getShapeStopsMap,
  getStopMap,
  getTripMap,
  shapeBounds,
} from "./util";
import { Vehicles } from "./vehicles";
export { TRAM_FEED };

const CENTER = MAP.center;
const ZOOM: number = MAP.zoom;
const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;


// Extract the filter type from the setFilter signature.
type FilterExpr = Parameters<maplibregl.Map["setFilter"]>[1];

export type Selected = {
  trip: Trip | null;
  vehicleId?: string | null;
  // Realtime run start (GTFS-R TripDescriptor) — needed to bridge to the PTV
  // Timetable run and fetch its stopping pattern. Set only for live trams.
  startTime?: string | null; // "HH:MM:SS" (may exceed 24h for after-midnight runs)
  startDate?: string | null; // "YYYYMMDD"
};

export const MapContext = React.createContext<{
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripMap: Map<string, Trip> | null;
  stopMap: Map<string, Stop> | null;
  hiddenIds: Set<string>;
  getVisibility: (id: string) => boolean;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  showTracks: boolean;
  setShowTracks: React.Dispatch<React.SetStateAction<boolean>>;
  // null = schedule not yet loaded → treat as "show all"
  activeShapeIds: Set<string> | null;
  liveShapeIds: Set<string>;
  // shape_id → variant role (main/depot/other), for suffixing route icons
  variantKinds: Map<string, VariantKind>;
  // shape_id → ordered GTFS stop_ids (a variant's stops, from stop_times)
  stopIdsByShape: Map<string, string[]> | null;
  // Modes whose whole network is drawn as a single-colour overlay (e.g. "tram").
  networkModes: Set<string>;
  setNetworkModes: React.Dispatch<React.SetStateAction<Set<string>>>;
  // Other transport modes (train/bus/coach) from the PTV GTFS, and which of
  // them are currently rendered (by feed folder number).
  modes: ModeInfo[];
  enabledModes: Set<string>;
  setEnabledModes: React.Dispatch<React.SetStateAction<Set<string>>>;
  // route_id → feed folder ("3" for tram). Groups routes by mode in the filters
  // and drives per-mode polyline visibility.
  routeFeed: Map<string, string>;
}>(Object.create(null));

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, maplibregl.Marker[]>
> | null>(null);

// Build the GeoJSON FeatureCollection for all route lines.
// One feature per unique (route, geometry) pair — deduplicated via the shared
// array reference that the server sends in compact dedup format.
function buildRoutesGeoJSON(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, Shape[]>,
  tripMap: Map<string, Trip>,
  variantKinds: Map<string, VariantKind>,
): { type: "FeatureCollection"; features: object[] } {
  // One representative trip per shape_id (first encountered).
  const tripForShape = new Map<string, Trip>();
  tripMap.forEach((trip) => {
    if (!trip.shape_id || tripForShape.has(trip.shape_id)) return;
    tripForShape.set(trip.shape_id, trip);
  });

  // Dedup: skip shape_ids whose route already has this geometry.
  const seenRouteGeom = new Map<string, Set<Shape[]>>();

  const features: object[] = [];
  for (const [shapeId, shapes] of shapesMap) {
    const trip = tripForShape.get(shapeId);
    if (!trip) continue;
    const route = routeMap.get(trip.route_id);
    if (!route) continue;

    let seen = seenRouteGeom.get(trip.route_id);
    if (!seen) { seen = new Set(); seenRouteGeom.set(trip.route_id, seen); }
    if (seen.has(shapes)) continue;
    seen.add(shapes);

    const { polylineColor } = getRouteColors(route);
    const isMain = variantSuffix(variantKinds.get(shapeId)) === "";

    const coords = shapes
      .slice()
      .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
      .map((s) => [s.shape_pt_lon, s.shape_pt_lat]);

    if (coords.length < 2) continue;

    features.push({
      type: "Feature",
      properties: {
        shape_id: shapeId,
        route_id: trip.route_id,
        feed: route.feed ?? TRAM_FEED,
        color: polylineColor,
        trip_id: trip.trip_id,
        is_main: isMain,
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
  const [selected, setSelected] = React.useState<Selected>({ trip: null });
  const [showTracks, setShowTracks] = React.useState(true);
  const [networkModes, setNetworkModes] = React.useState<Set<string>>(new Set());
  const [modes] = React.useState<ModeInfo[]>(MODES);
  const [enabledModes, setEnabledModes] = React.useState<Set<string>>(
    () => new Set(MODES.map((m) => m.feed)),
  );

  // Initialise MapLibre once the container div is mounted.
  React.useEffect(() => {
    if (!mapContainer.current) return;
    const m = new maplibregl.Map({
      container: mapContainer.current,
      style: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
      center: [CENTER.lng, CENTER.lat],
      zoom: ZOOM,
    });
    m.on("error", (e) => console.error("[maplibre]", e.error));
    m.on("load", () => {
      // Routes source — data is populated once GTFS loads.
      m.addSource("routes", { type: "geojson", data: EMPTY_GEOJSON });
      // Main route lines; visibility is controlled via setFilter.
      m.addLayer({
        id: "routes-line",
        type: "line",
        source: "routes",
        layout: { "line-join": "round", "line-cap": "butt" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": STROKE.route,
        },
        filter: ["==", ["get", "is_main"], true],
      });
      // Selected route is drawn above regular lines.
      m.addLayer({
        id: "selected-route",
        type: "line",
        source: "routes",
        layout: { "line-join": "round", "line-cap": "butt" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": STROKE.selected,
        },
        filter: ["==", ["get", "shape_id"], ""],
      });
      setMap(m);
    });
    return () => { m.remove(); };
  }, []);

  // Change cursor to pointer when hovering over a route.
  React.useEffect(() => {
    if (!map) return;
    const enter = () => { map.getCanvas().style.cursor = "pointer"; };
    const leave = () => { map.getCanvas().style.cursor = ""; };
    map.on("mouseenter", "routes-line", enter);
    map.on("mouseleave", "routes-line", leave);
    return () => {
      map.off("mouseenter", "routes-line", enter);
      map.off("mouseleave", "routes-line", leave);
    };
  }, [map]);

  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(null);
  const [shapesMap, setShapesMap] = React.useState<Map<string, Shape[]> | null>(null);
  const [tripMap, setTripMap] = React.useState<Map<string, Trip> | null>(null);
  const [stopMap, setStopMap] = React.useState<Map<string, Stop> | null>(null);
  const [stopIdsByShape, setStopIdsByShape] = React.useState<Map<string, string[]> | null>(null);
  const [activeShapeIds, setActiveShapeIds] = React.useState<Set<string> | null>(null);
  const [liveShapeIds, setLiveShapeIds] = React.useState<Set<string>>(new Set());

  // Load all GTFS data in bulk — routes/shapes/trips/stops combined across modes.
  React.useEffect(() => {
    Promise.all([
      getRouteMap(),
      getShapeMap(),
      getTripMap(),
      getStopMap(),
      getActiveShapeIds(),
      getShapeStopsMap(),
    ]).then(([routes, shapes, trips, stops, activeIds, shapeStops]) => {
      setRouteMap(routes);
      setShapesMap(shapes);
      setTripMap(trips);
      setStopMap(stops);
      setActiveShapeIds(activeIds ? new Set(activeIds) : null);
      setStopIdsByShape(shapeStops);
    });
  }, []);

  // route_id → feed folder ("3" = tram), read off each route's server-set tag.
  const routeFeed = React.useMemo(() => {
    const m = new Map<string, string>();
    routeMap?.forEach((route, id) => m.set(id, route.feed ?? TRAM_FEED));
    return m;
  }, [routeMap]);

  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const getVisibility = React.useCallback((id: string) => !hiddenIds.has(id), [hiddenIds]);

  const variantKinds = React.useMemo(
    () =>
      tripMap && shapesMap
        ? buildVariantKinds(tripMap, shapesMap, stopIdsByShape)
        : new Map<string, VariantKind>(),
    [tripMap, shapesMap, stopIdsByShape],
  );

  // Populate (or refresh) the routes GeoJSON source whenever data changes.
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !tripMap) return;
    const source = map.getSource("routes") as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    source.setData(buildRoutesGeoJSON(routeMap, shapesMap, tripMap, variantKinds) as Parameters<typeof source.setData>[0]);
  }, [map, routeMap, shapesMap, tripMap, variantKinds]);

  // Update the routes-line filter whenever visibility state changes.
  React.useEffect(() => {
    if (!map || !map.getLayer("routes-line")) return;
    const visibleFeeds = [...enabledModes].filter((feed) => !networkModes.has(feed));
    if (!networkModes.has(TRAM_FEED)) visibleFeeds.push(TRAM_FEED);
    const filter: FilterExpr = [
      "all",
      ["==", ["get", "is_main"], true],
      ["!", ["in", ["get", "route_id"], ["literal", [...hiddenIds]]]],
      ["in", ["get", "feed"], ["literal", visibleFeeds]],
    ] as FilterExpr;
    map.setFilter("routes-line", filter);
  }, [map, hiddenIds, enabledModes, networkModes]);

  // Keep the selected-route highlight in sync with the current selection.
  React.useEffect(() => {
    if (!map || !map.getLayer("selected-route")) return;
    const shapeId = selected.trip?.shape_id ?? "";
    map.setFilter("selected-route", ["==", ["get", "shape_id"], shapeId] as FilterExpr);
  }, [map, selected]);

  // Refs so click handlers always see the latest data without re-registering.
  const tripMapRef = React.useRef(tripMap);
  React.useEffect(() => { tripMapRef.current = tripMap; }, [tripMap]);
  const shapesMapRef = React.useRef(shapesMap);
  React.useEffect(() => { shapesMapRef.current = shapesMap; }, [shapesMap]);

  // Click a route line → select it and highlight it.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapLayerMouseEvent) => {
      const feature = e.features?.[0];
      if (!feature?.properties) return;
      const tripId = feature.properties.trip_id as string;
      const trip = tripMapRef.current?.get(tripId);
      if (!trip) return;
      setSelected({ trip });
      const shapes = trip.shape_id ? shapesMapRef.current?.get(trip.shape_id) : undefined;
      const bounds = shapes ? shapeBounds(shapes) : null;
      if (bounds) map.fitBounds(bounds, { padding: 80 });
    };
    map.on("click", "routes-line", handler);
    return () => { map.off("click", "routes-line", handler); };
  }, [map]);

  // Click on empty map → deselect.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapMouseEvent) => {
      const features = map.queryRenderedFeatures(e.point, { layers: ["routes-line"] });
      if (features.length === 0) setSelected({ trip: null });
    };
    map.on("click", handler);
    return () => { map.off("click", handler); };
  }, [map]);

  // Poll realtime vehicle positions.
  const [vehicleMap, setVehicleMap] = React.useState<Map<string, transit_realtime.IVehiclePosition>>(new Map());
  const markersMapRef = React.useRef(new Map<string, maplibregl.Marker[]>());

  React.useEffect(() => {
    if (!routeMap || !shapesMap || !tripMap) return;

    const update = async () => {
      try {
        const response = await fetch("/api/vehiclepositions");
        const feed: transit_realtime.IFeedMessage = await response.json();

        const newShapeIds: string[] = [];
        feed.entity?.forEach(({ vehicle }) => {
          if (!vehicle) return;
          const tripId = vehicle.trip?.tripId;
          if (tripId) {
            const shapeId = tripMap.get(tripId)?.shape_id;
            if (shapeId) newShapeIds.push(shapeId);
          }
        });
        if (newShapeIds.length > 0) {
          setLiveShapeIds((prev) => {
            const toAdd = newShapeIds.filter((id) => !prev.has(id));
            if (toAdd.length === 0) return prev;
            return new Set([...prev, ...toAdd]);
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
  }, [routeMap, shapesMap, tripMap]);

  return (
    <div className="relative h-screen w-screen overflow-hidden">
      <MapContext.Provider
        value={{
          map,
          routeMap,
          shapesMap,
          tripMap,
          stopMap,
          hiddenIds,
          getVisibility,
          setHiddenIds,
          selected,
          setSelected,
          showTracks,
          setShowTracks,
          activeShapeIds,
          liveShapeIds,
          variantKinds,
          stopIdsByShape,
          networkModes,
          setNetworkModes,
          modes,
          enabledModes,
          setEnabledModes,
          routeFeed,
        }}
      >
        <Filters />
        <TrackLayout />
        <ModeNetwork feed={TRAM_FEED} color={COLORS.defaultTram} />
        {MODES.map((mode) => (
          <ModeNetwork key={mode.feed} feed={mode.feed} color={mode.color} />
        ))}
        <Navigation />
        <Information />
        <Stops />
        <MarkersMapContext.Provider value={markersMapRef}>
          <div ref={mapContainer} className="absolute inset-0 z-0 h-full" />
          <Vehicles
            map={map}
            routeMap={routeMap}
            shapesMap={shapesMap}
            tripMap={tripMap}
            vehicleMap={vehicleMap}
            getVisibility={getVisibility}
            setSelected={setSelected}
            variantKinds={variantKinds}
          />
        </MarkersMapContext.Provider>
      </MapContext.Provider>
    </div>
  );
}

export default Maps;
