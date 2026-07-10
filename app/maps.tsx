// @refresh reset
"use client";

import { ModeInfo } from "@/types/modes";
import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import { VehiclePosition, VehiclePositions } from "@/types/vehiclepositions";
import { GoogleMap } from "@react-google-maps/api";
import React from "react";
import { MAP, STROKE, VEHICLES } from "./constants";
import { Filters } from "./filters";
import { Information } from "./information";
import { Navigation } from "./navigation";
import { Stops } from "./stops";
import { TrackLayout } from "./tracklayout";
import { TramNetwork } from "./tramnetwork";
import { buildVariantKinds, variantSuffix, VariantKind } from "./lib/variants";
import { MODES, TRAM_FEED } from "./lib/modes";
export { TRAM_FEED };
import { getActiveShapeIds, getRouteColors, getRouteMap, getShapeMap, getShapeStopsMap, getStopMap, getTripMap, getZIndex, simplifyPath, toPath, toleranceForZoom, ZIndexLayer } from "./util";
import { Vehicles } from "./vehicles";

const CENTER = MAP.center;
const ZOOM: number = MAP.zoom;
const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;
const ZOOM_DEBOUNCE = MAP.zoomDebounceMs;

// Modes with at most this many routes auto-render on load; larger ones (the bus
// feeds) stay opt-in so the client isn't overwhelmed at startup.
const AUTO_ENABLE_MAX_ROUTES = 150;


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
  // Other transport modes (train/bus/coach) from the PTV GTFS, and which of
  // them are currently rendered (by feed folder number).
  modes: ModeInfo[];
  enabledModes: Set<string>;
  setEnabledModes: React.Dispatch<React.SetStateAction<Set<string>>>;
  // route_id → feed folder ("3" for tram). Groups routes by mode in the filters
  // and drives per-mode polyline visibility.
  routeFeed: Map<string, string>;
  // Debounced current map zoom — consumers use this to re-simplify paths.
  zoom: number;
}>(Object.create(null));

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, google.maps.marker.AdvancedMarkerElement[]>
> | null>(null);



function Maps() {
  const [map, setMap] = React.useState<google.maps.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({
    polylines: [],
    trip: null,
  });
  const [showTracks, setShowTracks] = React.useState(true);
  // Modes shown as a single-colour whole-network overlay (empty = none).
  const [networkModes, setNetworkModes] = React.useState<Set<string>>(new Set());
  // Other transport modes (train/bus/coach) + which have their shapes rendered.
  // The lighter modes auto-enable so they render on load like trams; the huge
  // bus feeds stay opt-in to keep startup snappy.
  const [modes] = React.useState<ModeInfo[]>(MODES);
  const [enabledModes, setEnabledModes] = React.useState<Set<string>>(
    () => new Set(MODES.filter((m) => m.routeCount <= AUTO_ENABLE_MAX_ROUTES).map((m) => m.feed)),
  );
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

  // Everything is loaded once, in bulk: routes/shapes/trips/stops each contain
  // every mode combined. No per-mode fetching — a route's mode is read off its
  // `feed` tag.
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

  // Whether a shape's line should currently be drawn: its mode must be active
  // (tram always, unless its network overlay is on; other modes only when
  // enabled), the route not individually hidden, and it must be the main
  // geometry (variants appear only when selected in the filters).
  const shapeVisible = React.useCallback(
    (shapeId: string, routeId: string) => {
      const feed = routeFeed.get(routeId) ?? TRAM_FEED;
      const feedActive = feed === TRAM_FEED ? !networkModes.has(TRAM_FEED) : enabledModes.has(feed);
      return feedActive && !hiddenIds.has(routeId) && isMainShape(shapeId);
    },
    [routeFeed, networkModes, enabledModes, hiddenIds, isMainShape],
  );

  // Data is loaded in bulk, but polylines are only *built* for tram + enabled
  // modes — so the ~945 bus routes don't spawn thousands of polylines until you
  // turn buses on. Enabling a mode re-runs the builder to add its lines.
  const buildable = React.useCallback(
    (feed: string) => feed === TRAM_FEED || enabledModes.has(feed),
    [enabledModes],
  );

  const polylinesRef = React.useRef<Map<string, google.maps.Polyline>>(new Map());
  const shapeBoundsRef = React.useRef<Map<string, google.maps.LatLngBounds>>(new Map());
  const shapeRouteRef = React.useRef<Map<string, string>>(new Map()); // shape_id → route_id
  const polyIndexRef = React.useRef(0);
  // Build polylines for buildable shapes not drawn yet. Re-runs when a mode is
  // enabled, adding only its new lines. Visibility is reconciled below, so lines
  // start hidden here.
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !tripMap) return;

    const seenPairs = new Set<string>();
    const uniqueTrips: Trip[] = [];
    tripMap.forEach((trip) => {
      if (!trip.shape_id || polylinesRef.current.has(trip.shape_id)) return;
      if (!buildable(routeFeed.get(trip.route_id) ?? TRAM_FEED)) return;
      const key = `${trip.route_id}\0${trip.shape_id}`;
      if (!seenPairs.has(key)) { seenPairs.add(key); uniqueTrips.push(trip); }
    });

    for (const trip of uniqueTrips) {
      const { route_id, shape_id } = trip;
      if (!shape_id || polylinesRef.current.has(shape_id)) continue;
      const route = routeMap.get(route_id);
      if (!route || !shapesMap.has(shape_id)) continue;
      const rawPath = toPath(shapesMap.get(shape_id)!);
      const path = simplifyPath(rawPath, toleranceForZoom(zoomRef.current));
      const { polylineColor } = getRouteColors(route);
      const index = polyIndexRef.current++;
      const zIndex = getZIndex(index, ZIndexLayer.POLYLINE);

      const bounds = new google.maps.LatLngBounds();
      rawPath.forEach((point) => bounds.extend(point));

      const onClick = () => {
        const highlight = new google.maps.Polyline({
          map,
          path: simplifyPath(rawPath, toleranceForZoom(zoomRef.current)),
          strokeColor: polylineColor,
          strokeWeight: STROKE.selected,
          zIndex: getZIndex(index, ZIndexLayer.POLYLINE_SELECTED),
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
        visible: false, // reconciled by the visibility effect below
      });
      polyline.addListener("click", onClick);
      shapeRouteRef.current.set(shape_id, route_id);
      polylinesRef.current.set(shape_id, polyline);
      shapeBoundsRef.current.set(shape_id, bounds);
    }
  }, [map, routeMap, shapesMap, tripMap, buildable, routeFeed]);

  // Re-path only the in-viewport polylines each time the map settles (idle fires
  // after both zoom and pan). Off-screen polylines are skipped — their stored
  // path is stale but invisible, and will be updated when they scroll into view.
  React.useEffect(() => {
    if (!map || !shapesMap) return;
    const repath = () => {
      const viewport = map.getBounds();
      const tolerance = toleranceForZoom(map.getZoom() ?? ZOOM);
      polylinesRef.current.forEach((polyline, shapeId) => {
        const b = shapeBoundsRef.current.get(shapeId);
        if (viewport && b && !viewport.intersects(b)) return;
        const shapes = shapesMap.get(shapeId);
        if (shapes) polyline.setPath(simplifyPath(toPath(shapes), tolerance));
      });
    };
    const listener = map.addListener("idle", repath);
    return () => listener.remove();
  }, [map, shapesMap]);

  // Reconcile every line's visibility from the current mode/hide/network state.
  React.useEffect(() => {
    polylinesRef.current.forEach((polyline, shapeId) => {
      const routeId = shapeRouteRef.current.get(shapeId) ?? "";
      polyline.setVisible(shapeVisible(shapeId, routeId));
    });
  }, [shapeVisible]);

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
          modes,
          enabledModes,
          setEnabledModes,
          routeFeed,
          zoom,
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
