// @refresh reset
"use client";

import type { Route } from "@/types/route";

import type { ShapeDetail, ShapePath, ShapeRender } from "@/types/shape";
import type { VehicleMeta } from "@/types/vehicle";
import { StopDeparture } from "@/types/departures";
import { RouteType, Trip } from "@/types/gtfs";
import { Stop } from "@/types/stop";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { MAP, VEHICLES } from "../constants";
import { DEFAULT_SHOWN_FEEDS, defaultHiddenRouteIds } from "../filters/groups";
import {
  loadActiveFeeds,
  loadHiddenRoutes,
  saveActiveFeeds,
  saveHiddenRoutes,
} from "../lib/filterPersist";
import { shapeEvidence } from "../lib/live-evidence";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { setupMapLayers } from "../lib/map-setup";
import { buildRoutesGeoJSON } from "../lib/route-geojson";
import { computeMainShapeIds } from "../lib/variants";
import { RailStations } from "./rail-stations";
import { ShapeFixes } from "./shape-fixes";
import { RailTrack } from "./rail-track";
import { ResponsiveLayout } from "../shell/ResponsiveLayout";
import { UserLocation } from "./user-location";
import { Stops } from "./stops";
import { TramTrack } from "./tram-track";
import { TramSweepRings, TramTrackerStops } from "./tt-stops";
import { DisruptedRoutesContext } from "../hooks/useDisruptions";
import type { Status } from "../lib/status";
import { useSync } from "../hooks/useSync";
import { useLayerVisibility } from "../hooks/useLayerVisibility";
import { useMapData } from "../hooks/useMapData";
import { MapSettingsContext, useMapSettings } from "../hooks/useMapSettings";
import { useRouteLabels } from "../hooks/useRouteLabels";
import { useSelection } from "../hooks/useSelection";
import { stopFollowing } from "../hooks/useGeolocation";
import { useVehicleFollow } from "../hooks/useVehicleFollow";
import { HistoryContext, useHistory } from "../hooks/useHistory";
import { useVehicles } from "../hooks/useVehicles";
import { Vehicles } from "./vehicles";
const CENTER = MAP.center;
const ZOOM: number = MAP.zoom.default;

export type Selected = {
  // A TramTracker board row whose tram isn't on the map; selecting it shows its route, destination and fleet
  // info.
  departure?: StopDeparture;
  // A fleet number searched while not live (a "dummy" vehicle); see FleetInformation.
  fleet?: { routeType: RouteType; vehicleId: string };
  // A rail station's platforms, selected by clicking its hull (see app/stations.tsx).
  station?: { id: string; name: string; stopIds: string[]; stops: Stop[] };
  stop?: Stop;
  trip?: Trip;
  // Opened from the TramTracker debug overlay (app/map/tt-stops.tsx): the panel shows only what TramTracker
  // knows.
  ttDebug?: boolean;
  // A stop with no GTFS id, identified by its TramTracker StopNo.
  ttStop?: { lat: number; lon: number; name: string; stopNo: number };
  /** Every shape of the selected trip's merged variant, when the selector already knew them (a search hit),
   *  sparing a fetch of the whole route (76 KB for 20 ids). Absent means unknown: a line click or a
   *  departure row falls back to the route. */
  variantShapeIds?: string[];
  vehicle?: transit_realtime.IVehiclePosition;
};

export const SelectedContext = React.createContext<{
  // Follow mode: keep re-centring on a moving selection and re-scrolling the lists. A user pan or list
  // scroll turns it off; the Focus button re-arms it (see useVehicleFollow).
  autoFocus: boolean;
  // Bumped by the Focus button (and each new selection) — a one-shot "re-focus now" signal the lists
  // watch to re-scroll even when autoFocus itself didn't change (e.g. a static stop/route re-focus).
  focusNonce: number;
  refocus: () => void;
  selected: Selected;
  setAutoFocus: React.Dispatch<React.SetStateAction<boolean>>;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
}>(Object.create(null));

/** Route id → its status dot, decided whole by /api/sync (evidence and timetable). The shape sets are per
 *  shape, for an expanded row's variants. */
export const RouteStatusContext = React.createContext<Map<string, Status>>(
  new Map(),
);

/** Per-shape evidence for the routes a row has open, whichever mode: the poll is narrowed to visible feeds,
 *  so a hidden mode's variant otherwise had no dot. Unioned with the shape sets. */
export const SyncShapesContext = React.createContext<{
  gtfsr: Set<string>;
  tracker: Set<string>;
  unplaced: Set<string>;
}>({ gtfsr: new Set(), tracker: new Set(), unplaced: new Set() });

export const MapContext = React.createContext<{
  // Feeds with ≥1 visible route (derived from hiddenIds) — gates stop/vehicle
  // visibility by mode.
  activeFeeds: Set<string>;
  /** Load every shape of these routes — what a filter row needs when it is expanded. */
  ensureRouteShapes: (routeIds: Iterable<string>) => Promise<void>;
  /** Loads detail for these shapes if it isn't held, and returns the records, so a caller can act before the
   *  re-render. */
  ensureShapeDetails: (shapeIds: Iterable<string>) => Promise<ShapeDetail[]>;
  getVisibility: (id: string) => boolean;
  hiddenIds: Set<string>;
  // The current feed's stops alone — the base the stops source is built from, so a live stop renders
  // identically whether or not the archive is on.
  liveStopMap: Map<string, Stop> | null;
  // shape_ids that count as their route's main (busiest pattern per direction + overrides) — the
  // single source of truth for the icon suffix, shared by the filter and every single-shape icon.
  mainShapeIds: Set<string>;
  map: maplibregl.Map | null;
  /** Drawing fields for every shape with geometry loaded, including the ordered stops the ticks are built
   *  from (see buildRouteTicks). */
  renderMeta: Map<string, ShapeRender> | null;
  routeMap: Map<string, Route> | null;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  /** Shape detail for whatever has been asked for so far — a selection, or an expanded filter row.
   *  Lazily filled: a shape that is not in here has simply not been looked at yet. */
  shapeDetails: Map<string, ShapeDetail>;
  // Always empty now: every vehicle ships its own shapeId, so "asked and unresolvable" no longer arises.
  // Kept so the tri-state's consumers needn't change (see NO_SHAPELESS_TRIPS).
  shapelessTripIds: Set<string>;
  shapesMap: Map<string, ShapePath> | null;
  // Live and archived merged, live winning — what a lookup BY ID should answer, so an archived timeline
  // can name the places it calls at. The halves above are for drawing; this is for asking.
  stopMap: Map<string, Stop> | null;
  tripShapeMap: Map<string, string> | null;
  vehicleMetaMap: Map<string, VehicleMeta>;
  // The map's zoom once a zoom settles, so the panel can disable toggles for layers hidden at this zoom.
  zoom: number;
}>(Object.create(null));

// Live vehicles in their own context: the map gets a new reference every poll, and bundling it into
// MapContext would re-render every consumer. The info panel gets its one vehicle as a prop, so it stays
// memoised.
export const VehicleContext = React.createContext<
  Map<string, transit_realtime.IVehiclePosition>
>(new Map());

// Shapes with a live vehicle now, in their own context so only the filter's dots re-render as vehicles come
// and go.
export const LiveShapesContext = React.createContext<Set<string>>(new Set());
/** Shapes TramTracker currently places a tram on, layovers excluded — see trackerShapeIds. */
export const TrackerShapesContext = React.createContext<Set<string>>(new Set());

/** Shapes a NAMED vehicle is running with no current position — see StatusEvidence.unplaced. The third
 *  resolution of the same question the two contexts above answer: we know what is on it, not where. */
export const UnplacedShapesContext = React.createContext<Set<string>>(
  new Set(),
);

/** Fleet numbers that are parked rather than running — TramTracker's own layover flag, or a run that
 *  hasn't started (see layoverIds). Their markers are hidden, so nothing may count them as live evidence
 *  either. */
export const LayoverVehiclesContext = React.createContext<Set<string>>(
  new Set(),
);

/** Positions derived from a prediction, and those a live sighting still stands behind: what vehicleEvidence
 *  needs beside ApproximateVehiclesContext, which can't tell a timetable placement from a TramTracker
 *  estimate. */
export const PredictedVehiclesContext = React.createContext<Set<string>>(
  new Set(),
);
export const GhostVehiclesContext = React.createContext<Set<string>>(new Set());
export const ObservedVehiclesContext = React.createContext<Set<string>>(
  new Set(),
);

export const ApproximateVehiclesContext = React.createContext<Set<string>>(
  new Set(),
);

/** Fleet number → when the vehicle last actually reported, where that differs from its position's timestamp
 *  (a timetable placement carries its own freshness). The last-updated chip reads this. */
export const ReportedAtContext = React.createContext<Map<string, number>>(
  new Map(),
);

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, maplibregl.Marker[]>
> | null>(null);

/** A stable identity for the context value (see shapelessTripIds). */
const NO_SHAPELESS_TRIPS: Set<string> = new Set();

function Maps() {
  const mapContainer = React.useRef<HTMLDivElement>(null);
  const [map, setMap] = React.useState<maplibregl.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({});
  // Follow mode (see SelectedContext). A new selection re-arms it (render-time, no extra pass); the
  // Focus button and each new selection also bump focusNonce to re-scroll the lists.
  const [autoFocus, setAutoFocus] = React.useState(true);
  const [focusNonce, setFocusNonce] = React.useState(0);
  const refocus = React.useCallback(() => setFocusNonce((n) => n + 1), []);
  const [prevSelected, setPrevSelected] = React.useState(selected);
  if (selected !== prevSelected) {
    setPrevSelected(selected);
    // A trip-sync (the same vehicle continuing into a new run) isn't a fresh selection, so it neither
    // re-arms a follow the user turned off nor snaps the map back.
    const sameVehicle =
      selected.vehicle?.vehicle?.id != null &&
      selected.vehicle.vehicle.id === prevSelected.vehicle?.vehicle?.id;
    if (!sameVehicle) {
      setAutoFocus(true);
      setFocusNonce((n) => n + 1);
    }
  }
  // One thing holds the camera at a time: focusing a selection releases the location follow (the
  // vehicle-plus- dot pair is reachable only by arming locate while a vehicle is focused). Keyed on
  // focusNonce, which a trip-sync doesn't bump; an effect, because releasing publishes to the location
  // store.
  const someSelected = Object.values(selected).some(Boolean);
  React.useEffect(() => {
    if (someSelected) stopFollowing();
  }, [focusNonce, someSelected]);

  const settings = useMapSettings();
  const {
    debugMode,
    networkModes,
    nightMode,
    showArrows,
    showRouteLabels,
  } = settings;
  // Debug time travel: while set, the vehicle poll and the sweep read the archive and the dots are judged at
  // that instant (see app/hooks/useHistory.ts).
  const history = useHistory(
    process.env.NODE_ENV === "development" && debugMode,
  );
  const [zoom, setZoom] = React.useState(ZOOM);
  // One poll for everything kept current: alerts, and which routes are running.
  const sync = useSync();
  React.useEffect(() => {
    if (!mapContainer.current) return;
    const m = new maplibregl.Map({
      container: mapContainer.current,
      // Our baked PTV style (scripts/build-map-style.ts), so the first frame is already ours; tiles still
      // come from openfreemap.
      style: "/map-style.json",
      center: [CENTER.lng, CENTER.lat],
      zoom: ZOOM,
      // Credits render in the FAB rail (MapCredit): MapLibre's own sits where the mobile sheet covers it.
      attributionControl: false,
    });
    m.on("error", (e) => console.error("[maplibre]", e.error));
    m.on("load", () => {
      setupMapLayers(m);
      setMap(m);
    });
    return () => {
      m.remove();
    };
  }, []);

  React.useEffect(() => {
    if (!map) return;
    const enter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const leave = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("mouseenter", LAYERS.routes.line, enter);
    map.on("mouseleave", LAYERS.routes.line, leave);
    return () => {
      map.off("mouseenter", LAYERS.routes.line, enter);
      map.off("mouseleave", LAYERS.routes.line, leave);
    };
  }, [map]);

  // The live feed's maps. Fetching and default visibility read these rather than the archive-merged ones, so
  // an archived route can't feed back into what gets fetched.
  const {
    routeMap: liveRouteMap,
    shapesMap: liveShapesMap,
    renderMeta,
    tripShapeMap,
    setTripShapeMap,
    stopMap: liveStopMap,
    ensureFeeds,
    shapeDetails: liveShapeDetails,
    ensureShapeDetails,
    ensureRouteShapes,
  } = useMapData();
  // Persisted with the display settings (see filterPersist); a stored id for a gone route matches nothing,
  // so there's no validation.
  const [storedHidden] = React.useState(loadHiddenRoutes);
  // The modes that were on last time. Read before anything has loaded, so the FIRST geometry request can
  // ask for what this user actually has selected rather than for the defaults — see loadActiveFeeds.
  const [storedFeeds] = React.useState(loadActiveFeeds);
  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(
    () => new Set(storedHidden ?? undefined),
  );
  // First-time visitors get the default view once routes load (trams and trains, replacement buses hidden);
  // a stored selection is never overridden.
  const appliedDefault = React.useRef(storedHidden !== null);
  // State as well as the ref: geometry is fetched per visible feed, and the empty placeholder made every
  // feed look visible for one render.
  const [filtersSettled, setFiltersSettled] = React.useState(
    storedHidden !== null,
  );
  React.useEffect(() => {
    if (appliedDefault.current || !liveRouteMap) return;
    appliedDefault.current = true;
    setHiddenIds(defaultHiddenRouteIds(liveRouteMap.values()));
    setFiltersSettled(true);
  }, [liveRouteMap]);
  // Never persist the first-visit placeholder, or a reload strands the user on "everything shown".
  React.useEffect(() => {
    if (!appliedDefault.current) return;
    saveHiddenRoutes([...hiddenIds]);
  }, [hiddenIds]);
  const getVisibility = React.useCallback(
    (id: string) => !hiddenIds.has(id),
    [hiddenIds],
  );

  // Feeds with at least one visible, toggleable route: a mode is on iff a route of it shows, which drives
  // stop and vehicle visibility.

  const activeFeeds = React.useMemo(() => {
    const feeds = new Set<string>();
    if (liveRouteMap) {
      for (const route of liveRouteMap.values()) {
        // Only routes with a shape can be toggled; counting shapeless ones kept their feed active forever
        // (Replacement Bus: 11 of 18).
        if (!route.hasShape) continue;
        if (!hiddenIds.has(route.id))
          feeds.add(route.feed ?? String(route.type));
      }
    }
    return feeds;
  }, [liveRouteMap, hiddenIds]);

  const routeMap = liveRouteMap;
  const shapesMap = liveShapesMap;
  const shapeDetails = liveShapeDetails;
  const stopMap = liveStopMap;

  // Fetches geometry for a mode that comes on, by any path: the filter, a restored selection, a shared link.
  React.useEffect(() => {
    if (!filtersSettled) return; // see filtersSettled: the placeholder shows every feed as visible
    void ensureFeeds(activeFeeds);
    saveActiveFeeds([...activeFeeds]);
  }, [activeFeeds, ensureFeeds, filtersSettled]);

  // ...and requested at once from the stored set, since activeFeeds needs routeMap first;
  // DEFAULT_SHOWN_FEEDS covers a first visit.
  React.useEffect(() => {
    void ensureFeeds(storedFeeds ?? DEFAULT_SHOWN_FEEDS);
  }, [storedFeeds, ensureFeeds]);

  // The icon suffix's main set, shared by the filter and single-shape icons, over whatever detail is loaded
  // — per (route, direction), so a fully loaded route gets its full answer. Vehicle markers carry isMain
  // themselves.
  const mainShapeIds = React.useMemo(
    () => computeMainShapeIds(shapeDetails),
    [shapeDetails],
  );

  // A selection isolates the map to its route: base lines, labels and arrows hide.
  const selectedRoute = Boolean(selected.trip || selected.vehicle);

  // Corridor route-code labels, fed the LIVE maps: a withdrawn variant has no claim to a chip (the archive
  // added 668 corridors to the real 1,308), and it's the map's costliest geometry pass.
  useRouteLabels({
    map,
    routeMap: liveRouteMap,
    shapesMap: liveShapesMap,
    shapeDetails: renderMeta,
    hiddenIds,
    nightMode,
    networkModes,
    showRouteLabels,
    selectedRoute,
  });

  // Route lines in two halves, so toggling the archive leaves the live half (memoised on the live maps)
  // untouched.
  const liveRouteFeatures = React.useMemo(
    () =>
      liveRouteMap && liveShapesMap && renderMeta
        ? buildRoutesGeoJSON(liveRouteMap, liveShapesMap, renderMeta)
        : null,
    [liveRouteMap, liveShapesMap, renderMeta],
  );
  const appliedRoutes = React.useRef<{
    live: object | null;
    // A re-created source is empty, whatever was sent to its predecessor.
    source: unknown;
  }>({ source: null, live: null });
  React.useEffect(() => {
    if (!map || !liveRouteFeatures) return;
    const source = map.getSource(SOURCES.routes) as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!source) return;
    if (appliedRoutes.current.source !== source)
      appliedRoutes.current = { source, live: null };
    if (appliedRoutes.current.live === liveRouteFeatures) return;
    source.setData(liveRouteFeatures as Parameters<typeof source.setData>[0]);
    appliedRoutes.current = { source, live: liveRouteFeatures };
  }, [map, liveRouteFeatures]);

  useLayerVisibility({
    map,
    hiddenIds,
    networkModes,
    nightMode,
    showArrows,
    selectedRoute,
  });

  React.useEffect(() => {
    if (!map) return;
    const onZoom = () => setZoom(map.getZoom());
    onZoom();
    map.on("zoomend", onZoom);
    return () => void map.off("zoomend", onZoom);
  }, [map]);

  // Vehicles arrive already merged on the server — TramTracker estimates, schedule placements and reported
  // fixes, against one snapshot (see app/lib/vehicle-merge.ts). The map itself never touches the tram sweep.

  /** A followed ghost became a real vehicle (see useVehicles' onPinTakenOver). Only the vehicle is replaced:
   *  the trip and shape ids describe the same service. */
  const adoptTakenOverVehicle = React.useCallback(
    (vehicle: transit_realtime.IVehiclePosition) => {
      setSelected((prev) => (prev.vehicle ? { ...prev, vehicle } : prev));
    },
    [],
  );

  const {
    approximateIds: sweptIds,
    ghostIds,
    predictedIds,
    timestamp: snapshotAt,
    endedIds,
    layoverIds,
    markersMapRef,
    observedIds,
    placedTramIds,
    reportedAt,
    unschedulableIds,
    vehicleMap: vehicleMapWithTrams,
    vehicleMetaMap,
  } = useVehicles({
    activeFeeds,
    onPinTakenOver: adoptTakenOverVehicle,
    routeMap,
    // A ghost is named by its trip: it has no vehicle, and without a pin the server is never asked about it,
    // so its marker vanished when a vehicle took the trip over. snapshot.byTrip answers to this key.
    selectedVehicleId:
      selected.vehicle?.vehicle?.id ?? selected.vehicle?.trip?.tripId ?? null,
    setTripShapeMap,
  });
  const shapelessTripIds = NO_SHAPELESS_TRIPS;

  useSelection({
    map,
    selected,
    setSelected,
    routeMap,
    shapesMap,
    shapeDetails,
    ensureShapeDetails,
    ensureRouteShapes,
    tripShapeMap,
    setTripShapeMap,
    disruptedRoutes: sync.disruptions,
  });

  // Evidence for every status dot, from the same vehicles the map draws and resolved to a shape the same way
  // a marker is: a phantom (parked on its next trip) once lit route 48's "48a" over an empty route, and a
  // sweep shape could light a variant whose marker sits on another. Split by source (see app/lib/status.ts).
  // The clock comes from the response, not Date.now(), so render stays pure.
  const nowSeconds = Math.floor(snapshotAt / 1000);

  const { gtfsrShapeIds, trackerShapeIds, unplacedShapeIds } =
    React.useMemo(() => {
      const { gtfsr, tracker, unplaced } = shapeEvidence(
        [...vehicleMapWithTrams].map(([vehicleId, vehicle]) => {
          const fleetNumber = vehicle.vehicle?.id ?? vehicleId;
          const tripId = vehicle.trip?.tripId;
          return {
            vehicleId,
            tripId,
            startDate: vehicle.trip?.startDate,
            startTime: vehicle.trip?.startTime,
            timestampSec:
              vehicle.timestamp != null ? Number(vehicle.timestamp) : null,
            sweptLive: false,
            atLayover: layoverIds.has(fleetNumber),
            approximate: sweptIds.has(vehicleId),
            // A timetable position is flagged approximate too, so it's named separately or it reads as a
            // TramTracker sighting; `observed` and `ghost` refine it (see vehicleEvidence).
            observed: observedIds.has(vehicleId),
            predicted: predictedIds.has(vehicleId),
            ghost: ghostIds.has(vehicleId),
            shapeId: tripId ? tripShapeMap?.get(tripId) : undefined,
            // Needs no shape: a filter row must know whether anything runs it before its variants are
            // fetched.
            routeId: vehicleMetaMap.get(vehicleId)?.routeId,
          };
        }),
        nowSeconds,
        VEHICLES.staleSeconds,
      );
      return {
        gtfsrShapeIds: gtfsr,
        trackerShapeIds: tracker,
        unplacedShapeIds: unplaced,
      };
    }, [
      vehicleMapWithTrams,
      vehicleMetaMap,
      sweptIds,
      predictedIds,
      ghostIds,
      observedIds,
      layoverIds,
      tripShapeMap,
      nowSeconds,
    ]);

  useVehicleFollow({
    map,
    selected,
    autoFocus,
    setAutoFocus,
    vehicleMap: vehicleMapWithTrams,
  });

  // A watched vehicle can start a new run while selected. When the feed reports a different trip — or route,
  // since a swept tram has no trip (a route-72 tram stayed selected as a 16) — for the same vehicle, swap in
  // the fresh position, which reloads the route and timeline.
  React.useEffect(() => {
    const v = selected.vehicle;
    if (!v?.vehicle?.id) return;
    const live = vehicleMapWithTrams.get(v.vehicle.id);
    if (
      live &&
      (live.trip?.tripId !== v.trip?.tripId ||
        live.trip?.routeId !== v.trip?.routeId)
    ) {
      // Syncing an external polled store into the selection; the tripId guard means this fires only on
      // an actual trip change (not every poll), so it can't cascade.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelected((s) => (s.vehicle === v ? { ...s, vehicle: live } : s));
    }
  }, [selected, vehicleMapWithTrams]);

  const selectedContextValue = React.useMemo(
    () => ({
      selected,
      setSelected,
      autoFocus,
      setAutoFocus,
      focusNonce,
      refocus,
    }),
    // setSelected/setAutoFocus/refocus are stable; the rest are the real deps.
    [selected, autoFocus, focusNonce, refocus],
  );

  const mapContextValue = React.useMemo(
    () => ({
      map,
      routeMap,
      shapesMap,
      renderMeta,
      shapeDetails,
      ensureShapeDetails,
      ensureRouteShapes,
      tripShapeMap,
      stopMap,
      liveStopMap,
      hiddenIds,
      getVisibility,
      setHiddenIds,
      zoom,
      mainShapeIds,
      shapelessTripIds,
      activeFeeds,
      vehicleMetaMap,
    }),
    // setHiddenIds is a stable dispatcher — omitted from deps.
    [
      map,
      routeMap,
      shapesMap,
      renderMeta,
      shapeDetails,
      ensureShapeDetails,
      ensureRouteShapes,
      tripShapeMap,
      stopMap,
      liveStopMap,
      hiddenIds,
      getVisibility,
      zoom,
      mainShapeIds,
      shapelessTripIds,
      activeFeeds,
      vehicleMetaMap,
    ],
  );

  // Isolate one vehicle whenever its id is known — a pinned vehicle, or the one a clicked departure carries.
  // Keyed like vehicleMap; null for browse.
  const selectedVehicleId =
    selected.vehicle?.vehicle?.id ??
    selected.vehicle?.trip?.tripId ??
    selected.departure?.vehicleRef ??
    (selected.departure?.vehicleNo != null
      ? String(selected.departure.vehicleNo)
      : null) ??
    // A clicked departure with no live vehicle isolates to its trip id, matching no marker, rather than
    // showing the whole variant.
    (selected.departure
      ? (selected.departure.tripId ?? selected.trip?.trip_id ?? null)
      : null);
  // A route/variant pick shows that variant's vehicles, matched by pattern in Vehicles.tsx, since PTV
  // reissues one pattern under several shape_ids.
  const selectedShapeId =
    !selectedVehicleId && selected.trip
      ? (selected.trip.shape_id ?? null)
      : null;

  return (
    // min-w-[320px] is the smallest designed width (narrower scrolls horizontally). h-dvh, not h-screen:
    // 100vh on mobile is the height with the address bar hidden, so the page scrolled. w-full, not w-screen:
    // 100vw includes the vertical scrollbar, which forced a horizontal one.
    <div className="relative h-dvh w-full min-w-[320px] overflow-hidden">
      <SelectedContext.Provider value={selectedContextValue}>
        <MapContext.Provider value={mapContextValue}>
          <MapSettingsContext.Provider value={settings}>
            <HistoryContext.Provider value={history}>
              {/* Panels wrapped in the live-data contexts they consume, so only consumers re-render. */}
              <DisruptedRoutesContext.Provider value={sync.disruptions}>
                <LiveShapesContext.Provider value={gtfsrShapeIds}>
                  <TrackerShapesContext.Provider value={trackerShapeIds}>
                    <UnplacedShapesContext.Provider value={unplacedShapeIds}>
                      <RouteStatusContext.Provider value={sync.routeStatus}>
                        <SyncShapesContext.Provider value={sync.shapes}>
                        <LayoverVehiclesContext.Provider value={layoverIds}>
                          <ApproximateVehiclesContext.Provider value={sweptIds}>
                            <PredictedVehiclesContext.Provider
                              value={predictedIds}
                            >
                              <GhostVehiclesContext.Provider value={ghostIds}>
                                <ObservedVehiclesContext.Provider
                                  value={observedIds}
                                >
                                  <ReportedAtContext.Provider
                                    value={reportedAt}
                                  >
                                    <VehicleContext.Provider
                                      value={vehicleMapWithTrams}
                                    >
                                      <ResponsiveLayout selected={selected} />
                                    </VehicleContext.Provider>
                                  </ReportedAtContext.Provider>
                                </ObservedVehiclesContext.Provider>
                              </GhostVehiclesContext.Provider>
                            </PredictedVehiclesContext.Provider>
                          </ApproximateVehiclesContext.Provider>
                        </LayoverVehiclesContext.Provider>
                        </SyncShapesContext.Provider>
                      </RouteStatusContext.Provider>
                    </UnplacedShapesContext.Provider>
                  </TrackerShapesContext.Provider>
                </LiveShapesContext.Provider>
              </DisruptedRoutesContext.Provider>
              <RailTrack />
              <TramTrack />
              <TramTrackerStops />
              <TramSweepRings />
              <ShapeFixes />
              <Stops />
              <RailStations />
              <UserLocation />
              <MarkersMapContext.Provider value={markersMapRef}>
                <div
                  className="absolute inset-0 z-0 h-full"
                  ref={mapContainer}
                />
                <Vehicles
                  approximateIds={sweptIds}
                  endedIds={endedIds}
                  getVisibility={getVisibility}
                  layoverIds={layoverIds}
                  map={map}
                  observedIds={observedIds}
                  placedTramIds={placedTramIds}
                  reportedAt={reportedAt}
                  routeMap={routeMap}
                  selectedShapeId={selectedShapeId}
                  selectedVehicleId={selectedVehicleId}
                  setSelected={setSelected}
                  shapeDetails={shapeDetails}
                  tripShapeMap={tripShapeMap}
                  unschedulableIds={unschedulableIds}
                  vehicleMap={vehicleMapWithTrams}
                  vehicleMetaMap={vehicleMetaMap}
                />
              </MarkersMapContext.Provider>
            </HistoryContext.Provider>
          </MapSettingsContext.Provider>
        </MapContext.Provider>
      </SelectedContext.Provider>
    </div>
  );
}

export default Maps;
