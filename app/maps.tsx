// @refresh reset
"use client";

import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import { VehiclePosition, VehiclePositions } from "@/types/vehiclepositions";
import { GoogleMap } from "@react-google-maps/api";
import React from "react";
import simplify from "simplify-js";
import { MAP, STROKE, VEHICLES } from "./constants";
import { Filters } from "./filters";
import { Information } from "./information";
import { Navigation } from "./navigation";
import { Stops } from "./stops";
import { TrackLayout } from "./tracklayout";
import { TramNetwork } from "./tramnetwork";
import { buildVariantKinds, variantSuffix, VariantKind } from "./lib/variants";
import { getActiveShapeIds, getRouteColors, getRouteMap, getShapeMap, getShapeStopsMap, getStopMap, getTripMap, getZIndex, ZIndexLayer } from "./util";
import { Vehicles } from "./vehicles";

const CENTER = MAP.center;
const ZOOM: number = MAP.zoom;
const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;
const SIMPLIFY_TOLERANCE = MAP.simplifyTolerance;
const ZOOM_DEBOUNCE = MAP.zoomDebounceMs;


export type Selected = {
  polylines: google.maps.Polyline[];
  trip: Trip | null;
  vehicleId?: string | null; // fleet number, set when a live tram is selected
  // Realtime run start (GTFS-R TripDescriptor) — needed to bridge to the PTV
  // Timetable run and fetch its stopping pattern. Set only for live trams.
  startTime?: string | null; // "HH:MM:SS" (may exceed 24h for after-midnight runs)
  startDate?: string | null; // "YYYYMMDD"
};

export const MapContext = React.createContext<{
  map: google.maps.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripMap: Map<string, Trip> | null;
  stopMap: Map<string, Stop> | null;
  hiddenIds: Set<string>;
  getVisibility: (id: string) => boolean;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  showTracks: boolean; // OSM track-network overlay, drawn beneath the routes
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
}>(Object.create(null));

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, google.maps.marker.AdvancedMarkerElement[]>
> | null>(null);

function toPath(shapes: Shape[]) {
  return shapes
    .slice()
    .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
    .map((shape) => ({ lat: shape.shape_pt_lat, lng: shape.shape_pt_lon }));
}

// Simplify harder when zoomed out and finer when zoomed in, so route lines stay
// smooth at every zoom level instead of being frozen at the initial detail.
function toleranceForZoom(zoom: number) {
  return SIMPLIFY_TOLERANCE * Math.pow(2, ZOOM - zoom);
}

function simplifyPath(path: google.maps.LatLngLiteral[], tolerance: number) {
  const points = simplify(
    path.map((point) => ({ x: point.lng, y: point.lat })),
    tolerance,
    true,
  );
  return points.map((point) => ({ lat: point.y, lng: point.x }));
}


function Maps() {
  const [map, setMap] = React.useState<google.maps.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({
    polylines: [],
    trip: null,
  });
  const [showTracks, setShowTracks] = React.useState(true);
  // Modes shown as a single-colour whole-network overlay (empty = none).
  const [networkModes, setNetworkModes] = React.useState<Set<string>>(new Set());
  const [zoom, setZoom] = React.useState(ZOOM);
  const zoomRef = React.useRef(ZOOM);
  const zoomTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const onMapLoad = (map: google.maps.Map) => {
    map.setOptions({
      center: CENTER,
      clickableIcons: false,
      disableDefaultUI: true,
      mapId: process.env.NEXT_PUBLIC_GOOGLE_MAPS_ID,
      mapTypeId: google.maps.MapTypeId.ROADMAP,
      scaleControl: true,
      zoom: ZOOM,
      zoomControl: true,
    });
    setMap(map);
  };

  React.useEffect(() => {
    if (!map) return;
    const listener = map.addListener("click", () =>
      setSelected((prev) => {
        prev.polylines.forEach((polyline) => polyline.setMap(null));
        return { polylines: [], trip: null };
      }),
    );
    return () => listener.remove();
  }, [map]);

  // Track zoom (debounced) so route lines can be re-simplified at the new level.
  React.useEffect(() => {
    if (!map) return;
    const listener = map.addListener("zoom_changed", () => {
      if (zoomTimeoutRef.current) clearTimeout(zoomTimeoutRef.current);
      zoomTimeoutRef.current = setTimeout(() => {
        const z = map.getZoom();
        if (z != null) {
          zoomRef.current = z;
          setZoom(z);
        }
      }, ZOOM_DEBOUNCE);
    });
    return () => {
      listener.remove();
      if (zoomTimeoutRef.current) clearTimeout(zoomTimeoutRef.current);
    };
  }, [map]);

  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(null);
  const [shapesMap, setShapesMap] = React.useState<Map<string, Shape[]> | null>(null);
  const [tripMap, setTripMap] = React.useState<Map<string, Trip> | null>(null);
  const [stopMap, setStopMap] = React.useState<Map<string, Stop> | null>(null);
  // shape_id → ordered GTFS stop_ids (from stop_times); a variant's stops.
  const [stopIdsByShape, setStopIdsByShape] = React.useState<Map<string, string[]> | null>(null);
  // null = not yet loaded or endpoint failed → show all shapes (graceful degradation)
  const [activeShapeIds, setActiveShapeIds] = React.useState<Set<string> | null>(null);
  const [liveShapeIds, setLiveShapeIds] = React.useState<Set<string>>(new Set());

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

  // Track hidden routes (empty = all visible) so initial state needs no effect.
  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const getVisibility = React.useCallback((id: string) => !hiddenIds.has(id), [hiddenIds]);

  const variantKinds = React.useMemo(
    () =>
      tripMap && shapesMap
        ? buildVariantKinds(tripMap, shapesMap, stopIdsByShape)
        : new Map<string, VariantKind>(),
    [tripMap, shapesMap, stopIdsByShape],
  );
  // Only the main geometry of each route (no d/a suffix) is drawn on the map by
  // default; other variants are reachable only by selecting them in the filters.
  const isMainShape = React.useCallback(
    (shapeId: string) => variantSuffix(variantKinds.get(shapeId)) === "",
    [variantKinds],
  );

  const polylinesRef = React.useRef<Map<string, google.maps.Polyline>>(new Map());
  const shapeRouteRef = React.useRef<Map<string, string>>(new Map()); // shape_id → route_id
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !tripMap) return;
    if (polylinesRef.current.size > 0) return;

    // One representative trip per (route_id, shape_id) pair.
    const seenPairs = new Set<string>();
    const uniqueTrips: Trip[] = [];
    tripMap.forEach((trip) => {
      if (!trip.shape_id) return;
      const key = `${trip.route_id}\0${trip.shape_id}`;
      if (!seenPairs.has(key)) { seenPairs.add(key); uniqueTrips.push(trip); }
    });

    let index = 0;
    for (const trip of uniqueTrips) {
      const { route_id, shape_id } = trip;
      if (!shape_id) continue;
      const route = routeMap.get(route_id);
      if (!route || !shapesMap.has(shape_id)) continue;
      const path = toPath(shapesMap.get(shape_id)!);
      const { polylineColor } = getRouteColors(route);
      // Only the route's main geometry is drawn; variants (depot/other) stay
      // hidden until the user selects them in the filters. The schedule
      // (active/live) is conveyed by the filter status dot, not by hiding lines.
      const visible = !hiddenIds.has(route_id) && isMainShape(shape_id);
      const routeIndex = index++;
      const zIndex = getZIndex(routeIndex, ZIndexLayer.POLYLINE);

      const bounds = new google.maps.LatLngBounds();
      path.forEach((point) => bounds.extend(point));

      const onClick = () => {
        const selectedZ = getZIndex(index, ZIndexLayer.POLYLINE_SELECTED);
        const highlight = new google.maps.Polyline({
          map,
          path,
          strokeColor: polylineColor,
          strokeWeight: STROKE.selected,
          zIndex: selectedZ,
        });
        setSelected((prev) => {
          prev.polylines.forEach((p) => p.setMap(null));
          return { polylines: [highlight], trip };
        });
        map.fitBounds(bounds);
      };

      const polyline = new google.maps.Polyline({
        map,
        path,
        strokeColor: polylineColor,
        strokeWeight: STROKE.route,
        zIndex,
        visible,
      });
      polyline.addListener("click", onClick);
      shapeRouteRef.current.set(shape_id, route_id);
      polylinesRef.current.set(shape_id, polyline);
    }
  }, [map, routeMap, shapesMap, tripMap, hiddenIds, isMainShape]);

  // Sync polyline visibility whenever the user's hide toggle changes. Only main
  // geometry is drawn; schedule status is shown via the filter status dot. When
  // the tram network overlay is on, the per-route lines give way to it.
  React.useEffect(() => {
    const networkOn = networkModes.has("tram");
    polylinesRef.current.forEach((polyline, shapeId) => {
      const routeId = shapeRouteRef.current.get(shapeId) ?? "";
      polyline.setVisible(!networkOn && !hiddenIds.has(routeId) && isMainShape(shapeId));
    });
  }, [hiddenIds, isMainShape, networkModes]);

  // poll realtime vehicle positions
  const [vehicleMap, setVehicleMap] = React.useState<Map<string, VehiclePosition>>(new Map());
  const markersMapRef = React.useRef(new Map<string, google.maps.marker.AdvancedMarkerElement[]>());

  React.useEffect(() => {
    if (!routeMap || !shapesMap || !tripMap) return;

    const update = async () => {
      try {
        const response = await fetch("/api/vehiclepositions");
        const feed: VehiclePositions = await response.json();

        // Collect shape_ids from live vehicles; reveal unscheduled shapes they use.
        const newShapeIds: string[] = [];
        feed.entity?.forEach(({ vehicle }) => {
          const tripId = vehicle.trip?.trip_id;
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
            const id = vehicle.vehicle?.id ?? vehicle.trip?.trip_id;
            if (!id) return;
            next.set(id, vehicle);
            seen.add(id);
          });
          prev.forEach((_, id) => {
            if (seen.has(id)) return;
            next.delete(id);
            markersMapRef.current.get(id)?.forEach((marker) => {
              marker.map = null;
            });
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
        }}
      >
        <Filters />
        <TrackLayout />
        <TramNetwork />
        <Navigation />
        <Information />
        <Stops />
        <MarkersMapContext.Provider value={markersMapRef}>
          <GoogleMap onLoad={onMapLoad} mapContainerStyle={{ width: "100%", height: "100%" }}>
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
          </GoogleMap>
        </MarkersMapContext.Provider>
      </MapContext.Provider>
    </div>
  );
}

export default Maps;
