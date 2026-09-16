// @refresh reset
"use client";

import { StopDeparture } from "@/types/departures";
import { Feed } from "@/types/feed";
import { Route, RouteType, Shape, Stop, Trip } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { MAP, VEHICLES } from "../constants";
import { defaultHiddenRouteIds } from "../filters/groups";
import { loadHiddenRoutes, saveHiddenRoutes } from "../lib/filterPersist";
import { shapeEvidence } from "../lib/live-evidence";
import { useLiveTrams } from "../lib/live-trams";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { setupMapLayers } from "../lib/map-setup";
import { buildRoutesGeoJSON } from "../lib/route-geojson";
import { computeMainShapeIds } from "../lib/variants";
import { RailStations } from "./rail-stations";
import { RailTrack } from "./rail-track";
import { ResponsiveLayout } from "../shell/ResponsiveLayout";
import { UserLocation } from "./user-location";
import { Stops } from "./stops";
import { TramTrack } from "./tram-track";
import { DisruptionsContext, useDisruptions } from "../hooks/useDisruptions";
import { useLayerVisibility } from "../hooks/useLayerVisibility";
import { useMapData } from "../hooks/useMapData";
import {
  adoptMergeTargets,
  mergeArchive,
  useShapeArchive,
} from "../hooks/useShapeArchive";
import { MapSettingsContext, useMapSettings } from "../hooks/useMapSettings";
import { useRouteLabels } from "../hooks/useRouteLabels";
import { useSelection } from "../hooks/useSelection";
import { stopFollowing } from "../hooks/useGeolocation";
import { useVehicleFollow } from "../hooks/useVehicleFollow";
import { appNow } from "../hooks/useClock";
import { HistoryContext, useHistory } from "../hooks/useHistory";
import { useVehiclePolling } from "../hooks/useVehiclePolling";
import { PatternSchedule, ShapeMeta } from "../util";
import { Vehicles } from "./vehicles";
const CENTER = MAP.center;
const ZOOM: number = MAP.zoom.default;

export type Selected = {
  // A TramTracker departure-board row whose tram isn't on the map (no live vehicle,
  // no GTFS trip). Selecting it shows what TramTracker gives us — route, destination,
  // and fleet info from the physical tram number — instead of doing nothing.
  departure?: StopDeparture;
  // A fleet number searched but not live right now — a "dummy" vehicle. The panel shows its class/image
  // (via getFleet) and, for trams, locates the physical tram through TramTracker. See FleetInformation.
  fleet?: { routeType: RouteType; vehicleId: string };
  // A rail station (all platforms of one parent_station) selected by clicking the shaded
  // station hull — shows a merged departures board across every platform. See app/stations.tsx.
  station?: { id: string; name: string; stopIds: string[]; stops: Stop[] };
  stop?: Stop;
  trip?: Trip;
  vehicle?: transit_realtime.IVehiclePosition;
};

export const SelectedContext = React.createContext<{
  // Follow mode: while true, the map keeps re-centring on a selected (moving) vehicle and the
  // timeline / services list keeps re-scrolling to the current stop / next service. Turned off by a
  // user pan (vehicle) or a user scroll of the list; re-armed by the Focus button. See useVehicleFollow.
  autoFocus: boolean;
  // Bumped by the Focus button (and each new selection) — a one-shot "re-focus now" signal the lists
  // watch to re-scroll even when autoFocus itself didn't change (e.g. a static stop/route re-focus).
  focusNonce: number;
  refocus: () => void;
  selected: Selected;
  setAutoFocus: React.Dispatch<React.SetStateAction<boolean>>;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
}>(Object.create(null));

export const MapContext = React.createContext<{
  // Feeds with ≥1 visible route (derived from hiddenIds) — gates stop/vehicle
  // visibility by mode.
  activeFeeds: Set<string>;
  // Only the stops the current feed has DROPPED. Applied to the stops source as a diff on top of
  // liveStopMap, so switching the archive on and off adds and removes 43 features rather than rebuilding
  // all 29,072. Null when the archive is off. See stopMap for the one a lookup should use.
  archivedStopMap: Map<string, Stop> | null;
  getVisibility: (id: string) => boolean;
  hiddenIds: Set<string>;
  // The current feed's stops alone — the base the stops source is built from, so a live stop renders
  // identically whether or not the archive is on.
  liveStopMap: Map<string, Stop> | null;
  // shape_ids that count as their route's main (busiest pattern per direction + overrides) — the
  // single source of truth for the icon suffix, shared by the filter and every single-shape icon.
  mainShapeIds: Set<string>;
  map: maplibregl.Map | null;
  // pattern id → weekly first-stop departure minutes; drives the filter's time-aware status dot.
  patternSchedule: PatternSchedule | null;
  routeMap: Map<string, Route> | null;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  // trip_ids we asked the static feed about and that have NO shape — the other half of the icon
  // suffix's tri-state (see useVehiclePolling). A trip in neither this set nor tripShapeMap hasn't
  // resolved yet, and its variant is unknown rather than "not main".
  shapelessTripIds: Set<string>;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  shapesMap: Map<string, Shape[]> | null;
  // Live and archived merged, live winning — what a lookup BY ID should answer, so an archived timeline
  // can name the places it calls at. The halves above are for drawing; this is for asking.
  stopMap: Map<string, Stop> | null;
  tripShapeMap: Map<string, string> | null;
  // Current map zoom (updated when a zoom settles) — lets the panel disable toggles for layers that
  // aren't visible at this zoom (e.g. labels below MAP.zoom.label, arrows below MAP.zoom.arrow).
  zoom: number;
}>(Object.create(null));

// Live vehicle positions (id → position, values carry trip.tripId), refreshed every poll. Kept in its
// OWN context, separate from MapContext: vehicleMap gets a new reference on every poll, so bundling it
// with the (otherwise stable) map data would re-render every MapContext consumer — layers, panels,
// filters — a few times a second, even the ones that never read a vehicle. Only the departures-board
// rows consume this directly; the info panel gets its one selected vehicle as a prop (see Maps) so it
// can stay memoised and only re-render as that vehicle moves.
export const VehicleContext = React.createContext<
  Map<string, transit_realtime.IVehiclePosition>
>(new Map());

// shape_ids with a live vehicle on them right now (pruned each poll — see useVehiclePolling). Its own
// context, not MapContext: unlike the rest of the map data it changes as vehicles come and go, so only
// the filter (whose status dots depend on it) should re-render when it does — not every map layer.
export const LiveShapesContext = React.createContext<Set<string>>(new Set());
/** Shapes TramTracker currently places a tram on, layovers excluded — see trackerShapeIds. */
export const TrackerShapesContext = React.createContext<Set<string>>(new Set());
/** Fleet numbers that are parked rather than running — TramTracker's own layover flag, or a run that
 *  hasn't started (see layoverIds). Their markers are hidden, so nothing may count them as live evidence
 *  either. */
export const LayoverVehiclesContext = React.createContext<Set<string>>(
  new Set(),
);

// Fleet numbers whose position came from the TramTracker sweep rather than a vehicle report — the tram
// is really running, but where it is was interpolated between two stops, not measured (see Vehicles'
// approximateIds, which draws them translucent). Anything that says "live" about a vehicle needs this to
// tell a reported position from an inferred one.
export const ApproximateVehiclesContext = React.createContext<Set<string>>(
  new Set(),
);

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, maplibregl.Marker[]>
> | null>(null);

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
    // A trip-sync (same physical vehicle continuing into a new run — see the effect below) replaces
    // `selected` but isn't a fresh user selection, so it must NOT re-arm a follow the user turned off,
    // nor snap the map back. Re-arm only when the target actually changes. (The timeline still
    // re-scrolls to the new run via its focusKey = tripId.)
    const sameVehicle =
      selected.vehicle?.vehicle?.id != null &&
      selected.vehicle.vehicle.id === prevSelected.vehicle?.vehicle?.id;
    if (!sameVehicle) {
      setAutoFocus(true);
      setFocusNonce((n) => n + 1);
    }
  }
  // ONE THING HOLDS THE CAMERA AT A TIME. Focusing a selection takes it, so the location follow — if
  // the user had armed it — lets go. That includes vehicles: the pair state (a vehicle and the user's
  // dot framed together, see useVehicleFollow) is reachable in ONE direction only, by arming the locate
  // button while a vehicle is already focused. Selecting a vehicle is a request to look at the vehicle,
  // not a request for both, so it switches like anything else; the button is a second tap away.
  //
  // Keyed on focusNonce rather than on `selected`, because that is the app's own "focus this now"
  // signal: it is bumped for a genuine new selection and by the Focus button, and deliberately NOT for
  // a trip-sync — the same physical vehicle rolling onto its next run must not quietly drop the dot of
  // a user who had asked for both. An effect rather than the render-time block above, because releasing
  // publishes to the location store, and notifying subscribers mid-render would mean updating other
  // components while rendering this one.
  const someSelected = Object.values(selected).some(Boolean);
  React.useEffect(() => {
    if (someSelected) stopFollowing();
  }, [focusNonce, someSelected]);

  // Display toggles (their own context — see useMapSettings). Pull the few this component itself
  // needs for the hooks below; the rest reach consumers via MapSettingsContext.
  const settings = useMapSettings();
  const {
    debugMode,
    networkModes,
    nightMode,
    showArchive,
    showArrows,
    showRouteLabels,
  } = settings;
  // Debug time travel: while this holds an instant, the vehicle poll and the tram sweep both read the
  // archive instead of the wire, and the status dots are evaluated against that moment rather than now.
  // See app/hooks/useHistory.ts.
  const history = useHistory(
    process.env.NODE_ENV === "development" && debugMode,
  );
  // Current map zoom, tracked so the filter panel can disable toggles for layers hidden at this zoom.
  const [zoom, setZoom] = React.useState(ZOOM);
  // Active disruptions (service alerts), indexed by route_id / stop_id — polled once here, shared via
  // context to the filter and info panels.
  const disruptions = useDisruptions();
  // Initialise MapLibre once the container div is mounted.
  React.useEffect(() => {
    if (!mapContainer.current) return;
    const m = new maplibregl.Map({
      container: mapContainer.current,
      // Our own baked PTV base style (scripts/build-map-style.ts) — the map renders the PTV palette on
      // the first frame instead of flashing Liberty's defaults and restyling on load. Tiles still come
      // from openfreemap (the baked style keeps Liberty's sources); only the look is ours.
      style: "/map-style.json",
      center: [CENTER.lng, CENTER.lat],
      zoom: ZOOM,
      // We render the credits ourselves, in the FAB rail — see MapCredit. MapLibre's own control sits
      // inside the map container at the bottom right, which the mobile sheet covers at every snap, so
      // this map had no reachable attribution at all on a phone. Ours follows the layout instead.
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

  // Change cursor to pointer when hovering over a route.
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

  // The live feed's maps. An archived snapshot is merged into them below — everything between here and
  // that merge reads the LIVE maps deliberately: which feeds to fetch, and which routes are hidden by
  // default, are decisions about the network as it runs now, and letting an archived route feed back
  // into them would make the fetch depend on its own result.
  const {
    routeMap: liveRouteMap,
    shapesMap: liveShapesMap,
    shapeMetaMap: liveShapeMetaMap,
    tripShapeMap,
    setTripShapeMap,
    stopMap: liveStopMap,
    patternSchedule,
    ensureFeeds,
  } = useMapData();
  // Synthetic future-rail stations (SRL, Melbourne Airport Rail) merged into
  // stopMap below, plus the stop_ids each future-line phase serves in order (for
  // highlighting when one of its variants is selected).
  const [liveShapeIds, setLiveShapeIds] = React.useState<Set<string>>(
    new Set(),
  );

  // Persisted alongside the display settings (see filterPersist). Lazy-init from storage (client-only, so
  // no hydration concern). A stored id for a route that no longer exists is harmless — it simply matches
  // nothing — so no validation against the current routeMap is needed on load.
  const [storedHidden] = React.useState(loadHiddenRoutes);
  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(
    () => new Set(storedHidden ?? undefined),
  );
  // First-time visitors (no saved selection) get the default view once the routes load: show only trams,
  // metro trains and regional trains, with rail-replacement buses hidden. A user who has ever changed the
  // filters has a stored selection, so we never override it. Ref, not state — it only gates a one-shot.
  const appliedDefault = React.useRef(storedHidden !== null);
  // State as well as the ref, because something now READS the settled selection rather than just writing
  // it: geometry is fetched per visible feed, and the empty placeholder below makes every feed look
  // visible for one render — which fetched the whole network, the exact thing the split avoids.
  const [filtersSettled, setFiltersSettled] = React.useState(
    storedHidden !== null,
  );
  React.useEffect(() => {
    if (appliedDefault.current || !liveRouteMap) return;
    appliedDefault.current = true;
    setHiddenIds(defaultHiddenRouteIds(liveRouteMap.values()));
    setFiltersSettled(true);
  }, [liveRouteMap]);
  // Persist on change — but not the transient empty placeholder a first-time user holds before the default
  // is applied, or a reload in that window would strand them on "everything shown".
  React.useEffect(() => {
    if (!appliedDefault.current) return;
    saveHiddenRoutes([...hiddenIds]);
  }, [hiddenIds]);
  const getVisibility = React.useCallback(
    (id: string) => !hiddenIds.has(id),
    [hiddenIds],
  );

  // Feeds with at least one visible route — a mode is "on" iff a route of it shows.
  // Derived from hiddenIds (the single source of truth for selection), it drives
  // stop/vehicle visibility by mode so hiding a whole mode hides its stops too.
  // Route_ids that actually appear in the filter (they have a shape). Shapeless
  // routes can't be unchecked, so they must not keep a feed permanently "active" —
  // otherwise unchecking every zone never empties activeFeeds and the fast paths
  // (idle vehicle poll, no stops) never trigger.
  const shapedRouteIds = React.useMemo(() => {
    const s = new Set<string>();
    if (liveShapeMetaMap)
      for (const m of liveShapeMetaMap.values())
        if (m.route_id) s.add(m.route_id);
    return s;
  }, [liveShapeMetaMap]);

  const activeFeeds = React.useMemo(() => {
    const feeds = new Set<string>();
    if (liveRouteMap) {
      for (const route of liveRouteMap.values()) {
        if (!shapedRouteIds.has(route.route_id)) continue; // only toggleable routes gate visibility
        if (!hiddenIds.has(route.route_id))
          feeds.add(route.feed ?? String(route.route_type));
      }
    }
    return feeds;
  }, [liveRouteMap, hiddenIds, shapedRouteIds]);

  // Shapes the current feed has dropped, from the weekly archive (see useShapeArchive). Asked for the
  // feeds that are ON, so it narrows exactly as the live payload does — and held until the filters have
  // settled for the same reason ensureFeeds is: before then every feed reads as visible, so asking now
  // would fetch the archive for modes that are about to be switched off.
  const shapeArchive = useShapeArchive(
    activeFeeds,
    filtersSettled && showArchive,
    // So selecting an archived variant of an unticked mode fetches that mode's geometry.
    selected.trip?.shape_id ?? null,
  );
  // Live wins every key it has: the current feed is the truth about anything still running, and the
  // archive supplies only what it no longer carries. Without that ordering an archived shape_id that
  // the feed still ships — most of them — would replace a live shape that has a pattern and a schedule
  // with an archived copy that has neither.
  const routeMap = React.useMemo(
    () => mergeArchive(liveRouteMap, shapeArchive?.routeMap),
    [liveRouteMap, shapeArchive],
  );
  const shapesMap = React.useMemo(
    () => mergeArchive(liveShapesMap, shapeArchive?.shapesMap),
    [liveShapesMap, shapeArchive],
  );
  const shapeMetaMap = React.useMemo(
    () =>
      adoptMergeTargets(
        mergeArchive(liveShapeMetaMap, shapeArchive?.metaMap),
        liveShapeMetaMap,
      ),
    [liveShapeMetaMap, shapeArchive],
  );
  // Stops the live feed has dropped, so an archived timeline can name the places it calls at rather than
  // printing their ids. Live wins, as everywhere else — a stop the feed still carries describes itself.
  const stopMap = React.useMemo(
    () => mergeArchive(liveStopMap, shapeArchive?.stopMap),
    [liveStopMap, shapeArchive],
  );

  // Only the modes shown on a first visit have geometry to begin with (see useMapData), so ticking one
  // of the others fetches its routes here. Driven by activeFeeds rather than the checkbox, so it covers
  // every way a mode can come on — the filter, a restored selection, a shared link.
  React.useEffect(() => {
    if (!filtersSettled) return; // see filtersSettled: the placeholder shows every feed as visible
    void ensureFeeds(activeFeeds);
  }, [activeFeeds, ensureFeeds, filtersSettled]);

  // The route icon's "main" set — busiest pattern per (route, direction) + overrides. Shared by the
  // filter and every single-shape icon so their suffixes always agree.
  const mainShapeIds = React.useMemo(
    () => computeMainShapeIds(shapeMetaMap ?? new Map()),
    [shapeMetaMap],
  );

  // A route/vehicle/trip selection isolates the map to just that route's shape (the selected-route highlight
  // draws it) — the base route lines, their labels and per-route arrows all hide, like the vehicle markers.
  const selectedRoute = Boolean(selected.trip || selected.vehicle);

  // Combined route-code labels along shared corridors (owns the routeLabels source + chip images).
  //
  // Fed the LIVE maps, not the merged ones. A corridor label is a row of route-code chips saying which
  // services share this stretch of track, which is a statement about the network you can catch today —
  // a withdrawn variant has no claim to a chip, and with the archive on it was adding 668 corridors to
  // the 1,308 real ones. It is also the map's most expensive geometry pass (88ms live, 128ms with the
  // archive folded in), so keeping the archive out of its inputs is what makes the toggle cheap: the
  // corridors survive it untouched instead of being recomputed on every flick of the switch.
  useRouteLabels({
    map,
    routeMap: liveRouteMap,
    shapesMap: liveShapesMap,
    shapeMetaMap: liveShapeMetaMap,
    hiddenIds,
    nightMode,
    networkModes,
    showRouteLabels,
    selectedRoute,
  });

  // The route lines, built in two halves so the archive can be switched on and off without disturbing
  // the live network.
  //
  // The live half is memoised on the live maps alone, so it is rebuilt only when the feed's own data
  // changes — ticking a mode on, the first load — and NOT when the archive arrives or leaves.
  const liveRouteFeatures = React.useMemo(
    () =>
      liveRouteMap && liveShapesMap && liveShapeMetaMap
        ? buildRoutesGeoJSON(liveRouteMap, liveShapesMap, liveShapeMetaMap)
        : null,
    [liveRouteMap, liveShapesMap, liveShapeMetaMap],
  );
  // The archived half, built against the MERGED route map: a route can be archived in one variant and
  // running in another (RCE), and the live Route is the one that decides its colour and its name. The
  // shapes and their metadata come from the archive alone, so this yields exactly the features the
  // merged build produced for them — the dedup they skip is by array identity, and no archived geometry
  // shares one with a live shape (the server only serves paths the current feed has stopped drawing).
  const archivedRouteFeatures = React.useMemo(
    () =>
      routeMap && shapeArchive
        ? buildRoutesGeoJSON(
            routeMap,
            shapeArchive.shapesMap,
            shapeArchive.metaMap,
          )
        : null,
    [routeMap, shapeArchive],
  );

  // Apply them: the live half REPLACES the source, the archived half is a diff on top of it.
  //
  // Every feature carries its shape_id as a feature id, which is what lets the archive be removed by
  // name. So toggling it costs one add and one remove of its own ~110 lines; the 145 live ones are not
  // rebuilt, not re-sent, and not re-tiled by the worker. Both halves are driven from ONE effect rather
  // than two, because a live rebuild wipes the archive with it and has to re-add it in the same pass —
  // as separate effects the archive one would not re-run, and the lines would quietly disappear.
  const appliedRoutes = React.useRef<{
    archivedIds: (number | string)[];
    live: object | null;
    // The source instance the two above were applied to — a re-created source is an empty one, whatever
    // was last sent to its predecessor. See the same guard on the stops source, which is where the cost
    // of not having it showed up.
    source: unknown;
  }>({ source: null, live: null, archivedIds: [] });
  React.useEffect(() => {
    if (!map || !liveRouteFeatures) return;
    const source = map.getSource(SOURCES.routes) as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    if (appliedRoutes.current.source !== source)
      appliedRoutes.current = { source, live: null, archivedIds: [] };
    if (appliedRoutes.current.live !== liveRouteFeatures) {
      source.setData(liveRouteFeatures as Parameters<typeof source.setData>[0]);
      appliedRoutes.current = {
        source,
        live: liveRouteFeatures,
        archivedIds: [],
      };
    }
    const add = archivedRouteFeatures?.features ?? [];
    const remove = appliedRoutes.current.archivedIds;
    if (add.length === 0 && remove.length === 0) return;
    source.updateData({ remove, add } as Parameters<
      typeof source.updateData
    >[0]);
    appliedRoutes.current.archivedIds = add.map(
      (feature) => (feature as { id: string }).id,
    );
  }, [map, liveRouteFeatures, archivedRouteFeatures]);

  // Route-line layer styling (filter + colour + arrow visibility) from the display toggles.
  useLayerVisibility({
    map,
    hiddenIds,
    networkModes,
    nightMode,
    mainShapeIds,
    showArrows,
    selectedRoute,
  });

  // Track the map zoom (on settle) so the panel can disable toggles for layers hidden at this zoom.
  React.useEffect(() => {
    if (!map) return;
    const onZoom = () => setZoom(map.getZoom());
    onZoom();
    map.on("zoomend", onZoom);
    return () => void map.off("zoomend", onZoom);
  }, [map]);

  // Selection: highlighted route, on-demand shape loading, fit-to-selection, and click handlers.
  const { vehicleShapesMap, selectedShapeId: selectedVehicleShapeId } =
    useSelection({
      map,
      selected,
      setSelected,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      setTripShapeMap,
      liveShapeIds,
      debugMode,
      disruptions,
    });

  // Live vehicle positions (id → position) + their markers, polled on an interval.
  const { vehicleMap, markersMapRef, shapelessTripIds } = useVehiclePolling({
    routeMap,
    shapesMap,
    activeFeeds,
    tripShapeMap,
    setTripShapeMap,
    setLiveShapeIds,
    historyAt: history.at,
  });

  // The Vic GTFS-R tram feed reports only a FRACTION of the fleet — measured at 28 trams against the
  // TramTracker sweep's 164, with GTFS-R a strict subset — and it drops out entirely for long stretches.
  // So the sweep isn't an outage fallback, it's the rest of the network: without it the map shows a
  // sixth of the trams that are actually running.
  //
  // Merged per VEHICLE, not per feed: a tram GTFS-R reports keeps its real GPS position (and bearing,
  // and resolved trip); the sweep only supplies trams GTFS-R is silent about. Both key off the bare
  // fleet number, which is what GTFS-R uses as its tram vehicle id, so the two line up directly.
  //
  // Gated on trams being visible at all, because a sweep is ~300 upstream calls every 30s — with the
  // mode unchecked there's nothing to draw and no reason to poll.
  const sweptTrams = useLiveTrams(
    settings.showVehicles && activeFeeds.has(Feed.Tram),
  );

  // Synthesise a vehicle position per swept tram so the existing Vehicles layer draws, filters and
  // selects them like any other — no parallel layer. GTFS-R always wins on a fleet number it also
  // reports; these only fill the gaps.
  //
  // The position is the tram's NEXT stop, not an interpolated guess: TramTracker's ETAs are effectively
  // minute-quantised and ~18% of consecutive stop pairs share an identical time, so sliding a marker
  // along the segment would invent precision the data doesn't have. Accurate to one stop, and honest.
  // Returns the swept ids alongside the map: which markers ended up coming from the SWEEP, so the layer
  // can draw those as the approximations they are. Collected during the merge rather than taken from the
  // sweep wholesale, because a tram GTFS-R also reports keeps its real position and is not approximate.
  const { vehicleMapWithTrams, sweptIds } = React.useMemo(() => {
    if (sweptTrams.byFleet.size === 0)
      return { vehicleMapWithTrams: vehicleMap, sweptIds: new Set<string>() };
    const merged = new Map(vehicleMap);
    const swept = new Set<string>();
    // When these POSITIONS were computed, not when the boards behind them were read. The two differ: the
    // sweep reads boards every 30s, while the positions are re-interpolated every 15s, so a marker
    // stamped with `sweptAt` sat there visibly moving while its own last-updated badge aged past half a
    // minute. `positionsAt` is what the drawn position is actually current to.
    //
    // It does flatter the tram slightly — the underlying observation can be 30s older than the badge
    // implies — but a badge that disagrees with the marker it labels is the worse of the two.
    // Falls back to the sweep for a response predating positionsAt. Reading the clock here would be an
    // impure render, so both come from the server.
    const stampedAt = sweptTrams.positionsAt ?? sweptTrams.sweptAt;
    const timestamp = stampedAt
      ? Math.floor(Date.parse(stampedAt) / 1000)
      : undefined;
    // Metres between two points, for the divergence test below. Flat-earth approximation: over the few
    // hundred metres this compares, the error is centimetres.
    const metresBetween = (
      aLat: number,
      aLon: number,
      bLat: number,
      bLon: number,
    ) =>
      Math.hypot(
        (aLat - bLat) * 111_320,
        (aLon - bLon) * 111_320 * Math.cos((aLat * Math.PI) / 180),
      );
    // Smallest angle between two compass bearings, 0-180.
    const angleBetween = (a: number, b: number) => {
      const diff = Math.abs(a - b) % 360;
      return diff > 180 ? 360 - diff : diff;
    };
    // Read in this memo rather than passed in: it recomputes on every vehicle poll, which is the only
    // cadence staleness is measured at — the same reasoning as the staleness check in the Vehicles layer.
    // The APP clock, so a frozen snapshot weighs its archived fixes against their own moment; against the
    // wall clock every one of them is stale and the sweep's estimate wins by default.
    const nowSeconds = Math.floor(appNow() / 1000);
    const selectedFleetNumber = selected.vehicle?.vehicle?.id ?? null;
    for (const [fleetNumber, tram] of sweptTrams.byFleet) {
      if (!tram.routeId || tram.lat == null || tram.lon == null) continue;
      // GTFS-R wins outright on a fleet number it reports: a real position beats an interpolated one.
      // (In "tramtracker" mode its trams are already gone, so every one falls through.)
      //
      // Two exceptions, both about a tram the feed also reports.
      //
      // 1. STALE FIX — the feed's last report is older than a marker is allowed to be. The reported
      //    position is then worse than the estimate: it says where the tram WAS, minutes ago, while the
      //    sweep is still tracking it stop by stop. So the marker moves to the estimate and joins
      //    `swept`, which draws it translucent (see approximateIds) and makes everything downstream read
      //    it as approximate rather than live. It reverts by itself the moment a fresh fix arrives —
      //    this runs on every poll, so there is no state to unwind.
      // 2. SELECTED — for the one tram the user has open, the estimate is drawn TOO, as a second marker
      //    under a suffixed key, so the gap between reported and estimated is visible rather than
      //    described. Only for the selection: doing it for the whole fleet doubles every tram marker.
      //    The key is suffixed so the layer mounts a separate marker; the vehicle id inside stays the
      //    real fleet number so a click still resolves the tram's fleet data, and the markersMap
      //    collision that causes is harmless (each marker removes itself on unmount — that map is only a
      //    belt-and-braces cleanup for vehicles dropping off the feed).
      const reported = merged.get(fleetNumber);
      if (reported) {
        const fixAge = nowSeconds - Number(reported.timestamp ?? 0);
        // Three reasons to stop believing the reported POSITION — all of them about the position itself,
        // since that is what this decides. Any one moves the marker to the estimate.
        //
        // STALE — the fix is older than a marker is allowed to be (VEHICLES.staleSeconds, set at 3
        //   minutes because the tram feed itself runs ~100s behind), so it says where the tram WAS.
        //
        // (A disagreement about the TRIP is deliberately NOT one of them. The sweep's trip already wins
        //   server-side, and a feed entry can be late onto the next run while its GPS is perfectly
        //   current — which is the normal state of affairs at a turnaround. Discarding the position for
        //   it made a tram bounce onto the estimate and back as the flag armed and lapsed on its 2-minute
        //   TTL: tram 2088 was thrown away with its fix 106s old, 154m from the estimate and its heading
        //   agreeing to 20°. Live, 11 trams carried the flag; 7 were caught by the position tests below
        //   anyway, and the other 4 all had sound positions. Where the feed really is on the opposite
        //   leg — the case this was written for — the heading test catches it directly.)
        //
        // IRRECONCILABLE — the two positions are further apart than the estimate's own error plus the
        //   distance the tram could have covered since the fix. Melbourne trams average ~16 km/h
        //   door-to-door, so a 100-second-old fix sits ~440m back; the slack on top of that is what the
        //   estimate itself is worth, since it interpolates along a leg rather than measuring (see
        //   VEHICLES.estimateSlackMetres). Past the two combined the feed is not late, it is wrong.
        //
        //   The slack is the whole reason this test isn't backwards. Age-proportional alone, a FRESH fix
        //   got almost no allowance, so every GTFS-R update was immediately overridden by the estimate
        //   and then handed back as the fix aged — the flicker you get when the marker is redrawn every
        //   five seconds by one source and every fifteen by the other.
        const reachMetres =
          VEHICLES.estimateSlackMetres + Math.max(fixAge, 0) * (16_000 / 3600);
        const reportedLat = reported.position?.latitude;
        const reportedLon = reported.position?.longitude;
        const diverged =
          reportedLat != null &&
          reportedLon != null &&
          metresBetween(tram.lat, tram.lon, reportedLat, reportedLon) >
            reachMetres;
        // WRONG LEG — the feed's own heading points the opposite way to the direction the tram's matched
        //   stop pattern has it travelling. TramTracker's pattern is the stronger claim: it comes from
        //   the tram's own predicted stops, in order, while the feed states a heading without ever
        //   reconciling it against the run. So a reversed heading condemns the whole entry — a position
        //   on the reverse leg is not a late fix, it's the wrong tram's worth of data.
        //
        //   This is what the two tests above miss on route 30, whose trams the feed persistently tags
        //   with the reverse leg: the trip id AGREES with ours (so nothing was replaced) and both legs
        //   run down the same streets, so the gap can be tens of metres and sit well inside the reach
        //   (tram 2097 reported 15m away, facing 179° wrong). Distance can't separate those, and being
        //   distance-based it also flickered — the reach grows with the age of the fix, so the same
        //   entry was distrusted on one poll and believed on the next. A heading is age-independent, so
        //   a tram whose feed entry is on the wrong leg now STAYS on its TramTracker position.
        const reportedBearing = reported.position?.bearing;
        const wrongLeg =
          tram.bearing != null &&
          reportedBearing != null &&
          angleBetween(reportedBearing, tram.bearing) >
            VEHICLES.reversedBearingDegrees;
        const distrusted =
          fixAge > VEHICLES.staleSeconds || diverged || wrongLeg;
        if (distrusted) {
          merged.set(fleetNumber, {
            ...reported,
            position: {
              latitude: tram.lat,
              longitude: tram.lon,
              ...(tram.bearing != null ? { bearing: tram.bearing } : {}),
            },
            // The estimate's own freshness, so the age badge stops counting up from the dead fix.
            timestamp,
          });
          swept.add(fleetNumber);
          // Selected: keep the REPORTED position too, under its own key, so the disagreement is visible
          // rather than silently resolved. Not added to `swept` — it is a real fix, whatever else is
          // wrong about the entry, and should draw solid against the translucent estimate.
          if (fleetNumber === selectedFleetNumber)
            merged.set(`${fleetNumber}~feed`, reported);
          continue;
        }
        if (fleetNumber !== selectedFleetNumber) continue;
      }
      const key = reported ? `${fleetNumber}~tt` : fleetNumber;
      swept.add(key);
      merged.set(key, {
        vehicle: { id: fleetNumber },
        // The trip the sweep ASSIGNED this tram — resolved across the whole fleet, so it's unique and
        // trustworthy (see assignTramTrips). Carrying it makes the tram resolvable by trip everywhere a
        // real vehicle is: the Services board can tell that this vehicle is on this trip (and so which of
        // its runs is live), and clicking a row keeps the vehicle instead of dropping it.
        //
        // Omitted while the sweep hasn't placed it, rather than fabricated — that was the original
        // reason for leaving it out, and it still holds for an unmatched tram.
        trip: {
          routeId: tram.routeId,
          ...(tram.tripId ? { tripId: tram.tripId } : {}),
        },
        // The bearing is derived from the route's stop order, not reported — see TramSighting.bearing.
        // Supplying it means the marker points the right way like any other vehicle; the layer only
        // infers a heading from the trip's shape, which a tram with no trip doesn't have.
        position: {
          latitude: tram.lat,
          longitude: tram.lon,
          ...(tram.bearing != null ? { bearing: tram.bearing } : {}),
        },
        timestamp,
      });
    }
    return { vehicleMapWithTrams: merged, sweptIds: swept };
  }, [vehicleMap, sweptTrams, selected.vehicle]);

  // The running variant per swept tram, from its headboard ("3a" → "a", "57" → ""). Without this the
  // Vehicles layer falls back to assuming an unresolvable tram is a variant, which would suffix every
  // one of them.
  //
  // Carries the headboard's route too, so the layer can check it's about the route the marker is drawing.
  // A tram GTFS-R still has on the run it just finished, while the boards already show the next one,
  // would otherwise take its badge from the feed and its variant from the headboard: tram 5002, route 6
  // in the feed and "1d" on its board, drew as "6d".
  const sweptSuffixes = React.useMemo(() => {
    const out = new Map<
      string,
      {
        // True when this came from the REMEMBERED set rather than the current sweep — good enough to
        // label a marker, not evidence that the tram is running right now. See the Vehicles layer, which
        // hides a vehicle nothing can describe.
        fromMemory: boolean;
        routeId: string | null;
        routeNo: string;
        // The shape the sweep matched this tram to. The fallback when the trip cannot be resolved
        // through tripShapeMap — which for a sweep-only tram is ALWAYS: that map is built from the
        // metadata's representative trips and grown by the vehicle poller, and the poller only walks
        // the GTFS-R feed. A tram the feed cannot see therefore never gets its trip into it.
        shapeId: string | null;
        suffix: string;
      }
    >();
    for (const [fleetNumber, tram] of sweptTrams.byFleet) {
      const entry = {
        routeNo: tram.routeNo,
        suffix: tram.headBoardRouteNo.replace(/^\d+/, ""),
        // The GTFS route behind the headboard number, so a marker whose feed route DISAGREES with the
        // boards can be redrawn as the route TramTracker says it's running (see Vehicles).
        routeId: tram.routeId,
        shapeId: tram.shapeId,
        fromMemory: false,
      };
      // EVERY key this tram can be drawn under, because they are all the same physical tram and must
      // read identically. The merge above draws it as `<fleet>` normally, adds `<fleet>~tt` for the
      // estimate beside a trusted reported position, and moves the REPORTED position to `<fleet>~feed`
      // when the entry is distrusted and the estimate takes the plain key. Registering only the first
      // two left the `~feed` marker falling through to the layer's shape-derived guess, so a selected
      // tram showed its headboard on one marker and a GTFS variant letter on the other — tram 6078
      // drawn "86d" against a panel, and an estimate marker, both saying "86".
      out.set(fleetNumber, entry);
      out.set(`${fleetNumber}~tt`, entry);
      out.set(`${fleetNumber}~feed`, entry);
    }
    // Then the trams the boards have stopped naming, under the same keys — their last known headboard,
    // which is still TramTracker's word and still better than guessing a variant off the GTFS shape. Set
    // second and never over a live entry, so a tram in this sweep always wins over a memory of it.
    for (const [fleetNumber, tram] of sweptTrams.remembered) {
      if (out.has(fleetNumber)) continue;
      const entry = {
        routeNo: tram.routeNo,
        suffix: tram.headBoardRouteNo.replace(/^\d+/, ""),
        routeId: tram.routeId,
        // A memory carries no shape, and needs none: fromMemory entries are never live evidence
        // (isRunning wants a LIVE sighting), so nothing ever reads this one.
        shapeId: null,
        fromMemory: true,
      };
      out.set(fleetNumber, entry);
      out.set(`${fleetNumber}~tt`, entry);
      out.set(`${fleetNumber}~feed`, entry);
    }
    return out;
  }, [sweptTrams]);

  // Trams that are not going anywhere yet — sitting at the origin of a run they haven't started. The
  // boards name them, so the sweep places them, but a marker for a stationary tram is clutter: ~8% of
  // the fleet stacked on termini. The layer skips them unless one is the selection, so they stay
  // findable — this set never leaves the render path, and search indexes the vehicle map.
  //
  // TWO reasons, unioned into one set on purpose. `atLayover` is TramTracker's own flag; `awaitingRun`
  // is the same state it does not flag — nothing behind the tram and its first call minutes away (see
  // awaitingRunStart). They mean the same thing to every surface that reads this, and keeping them as
  // one set is what stops the map, the status dots and the search rows disagreeing about which trams
  // count as running.
  //
  // Keyed by FLEET NUMBER, not by map key, because the tram is parked whichever source drew it: the same
  // number hides the sweep's estimate and the feed's own entry for a tram idling at a terminus.
  const layoverIds = React.useMemo(() => {
    const out = new Set<string>();
    for (const [fleetNumber, tram] of sweptTrams.byFleet)
      if (tram.atLayover || tram.awaitingRun) out.add(fleetNumber);
    return out;
  }, [sweptTrams]);

  // The evidence behind every status dot, derived from the SAME vehicles the map draws and resolved to a
  // shape the SAME way a marker resolves its own (tripShapeMap, keyed on the trip). Both halves matter:
  //
  //  · Same vehicles — isRunning is the map's own gate, so a dot cannot claim a vehicle the layer has
  //    already declined to draw. It used to: a phantom (a vehicle the feed parks on its NEXT trip before
  //    running it) lit its variant while its marker was suppressed, which is why route 48's single-trip
  //    "48a" variants showed a live dot over an empty route.
  //  · Same shape — deriving the tracker set from the sweep's own tram.shapeId instead would let the dot
  //    land on one variant while the marker, resolved through the trip, belongs to another. Selecting the
  //    lit variant would then filter the marker out.
  //
  // Split by source rather than merged, because the two mean different things: a GTFS-R position is the
  // vehicle reporting itself, a TramTracker one is a stop board predicting it. See app/lib/status.ts.
  // The clock the staleness test runs against, taken from the data rather than from Date.now(): reading
  // the wall clock during render is impure, and the marker timestamps above already solve it the same
  // way. The sweep's own stamp when there is one, else the freshest fix in the feed — both advance on
  // every poll, which is exactly when this recomputes anyway.
  const nowSeconds = React.useMemo(() => {
    const stampedAt = sweptTrams.positionsAt ?? sweptTrams.sweptAt;
    if (stampedAt) {
      const parsed = Math.floor(Date.parse(stampedAt) / 1000);
      if (!Number.isNaN(parsed)) return parsed;
    }
    let newest = 0;
    for (const vehicle of vehicleMapWithTrams.values())
      newest = Math.max(newest, Number(vehicle.timestamp ?? 0));
    return newest;
  }, [sweptTrams, vehicleMapWithTrams]);

  const { gtfsrShapeIds, trackerShapeIds } = React.useMemo(() => {
    const { gtfsr, tracker } = shapeEvidence(
      [...vehicleMapWithTrams].map(([vehicleId, vehicle]) => {
        const fleetNumber = vehicle.vehicle?.id ?? vehicleId;
        const swept = sweptSuffixes?.get(vehicleId);
        const tripId = vehicle.trip?.tripId;
        return {
          vehicleId,
          tripId,
          startDate: vehicle.trip?.startDate,
          startTime: vehicle.trip?.startTime,
          timestampSec:
            vehicle.timestamp != null ? Number(vehicle.timestamp) : null,
          sweptLive: !!swept && !swept.fromMemory,
          atLayover: layoverIds.has(fleetNumber),
          approximate: sweptIds.has(vehicleId),
          // The marker's own resolution first, so a dot and its marker land on the same variant; the
          // sweep's matched shape second, which is the only one a sweep-only tram has. Route 30 is
          // entirely sweep-only — the GTFS-R tram feed does not carry it — so without the fallback its
          // trams contributed no evidence at all and the route showed no running dot.
          shapeId:
            (tripId ? tripShapeMap?.get(tripId) : undefined) ?? swept?.shapeId,
        };
      }),
      nowSeconds,
      VEHICLES.staleSeconds,
    );
    return { gtfsrShapeIds: gtfsr, trackerShapeIds: tracker };
  }, [
    vehicleMapWithTrams,
    sweptSuffixes,
    sweptIds,
    layoverIds,
    tripShapeMap,
    nowSeconds,
  ]);

  // Follow the selected vehicle on the map while autoFocus is on (re-centres each poll).
  useVehicleFollow({
    map,
    selected,
    autoFocus,
    setAutoFocus,
    vehicleMap: vehicleMapWithTrams,
  });

  // A watched vehicle can finish its run and start a new trip/route while it stays selected.
  // selected.vehicle is only the snapshot from selection time, so when the live feed reports a
  // different trip for the same physical vehicle, swap in the fresh position — this reloads the route
  // and stop timeline for the new run (and, being a new `selected`, re-arms focus). Guarded so an
  // unchanged service doesn't churn every poll. Only works when the feed gives a stable vehicle id
  // (the map key falls back to tripId, which itself changes on a new trip).
  //
  // routeId is checked as well as tripId because a tram from the sweep has NO trip — the tripId guard
  // alone would never fire for one, leaving a tram that changed service pinned to its old route (a
  // route-72 tram observed still selected as a 16).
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
    // setSelected/setAutoFocus/refocus are stable; selected/autoFocus/focusNonce are the real deps.
    [selected, autoFocus, focusNonce, refocus],
  );

  const mapContextValue = React.useMemo(
    () => ({
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      liveStopMap,
      archivedStopMap: shapeArchive?.stopMap ?? null,
      patternSchedule,
      hiddenIds,
      getVisibility,
      setHiddenIds,
      zoom,
      mainShapeIds,
      shapelessTripIds,
      activeFeeds,
    }),
    // setHiddenIds is a stable dispatcher — omitted from deps.
    [
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      liveStopMap,
      shapeArchive,
      patternSchedule,
      hiddenIds,
      getVisibility,
      zoom,
      mainShapeIds,
      shapelessTripIds,
      activeFeeds,
    ],
  );

  // Vehicle markers follow the selection, mirroring the stops/ticks. Isolate a single vehicle whenever
  // we know its id — a pinned live vehicle, OR the vehicle id a clicked departure carries (so an
  // upcoming departure shows just that one vehicle, wherever it is, not every vehicle on the route).
  // Keyed the same way as vehicleMap (vehicle id, else trip id); null → browse view.
  const selectedVehicleId =
    selected.vehicle?.vehicle?.id ??
    selected.vehicle?.trip?.tripId ??
    selected.departure?.vehicleRef ??
    (selected.departure?.vehicleNo != null
      ? String(selected.departure.vehicleNo)
      : null) ??
    // A specific service (a clicked departure) with no live vehicle: isolate to its trip id — which
    // matches no marker — so we render ONLY its vehicle (none here), never every vehicle on the
    // variant. A bare route/variant selection has no departure, so this stays null and selectedShapeId
    // (below) shows all the variant's vehicles instead.
    (selected.departure
      ? (selected.departure.tripId ?? selected.trip?.trip_id ?? null)
      : null);
  // A route/variant picked with no vehicle id (map line / filter panel) shows only the vehicles running
  // that exact variant — not every vehicle on the route. Vehicles.tsx matches by the shape's *pattern*
  // (a variant), because PTV reissues one pattern's geometry under several shape_ids per service period,
  // so a running vehicle usually reports a different shape_id from the variant's representative.
  const selectedShapeId =
    !selectedVehicleId && selected.trip
      ? (selected.trip.shape_id ?? null)
      : null;

  return (
    // min-w-[320px]: the smallest width the layout is designed for (the standard mobile floor). Narrower
    // than that, the app holds 320px and the page scrolls horizontally (body overflow) instead of the UI
    // squishing below what it's built for.
    //
    // h-dvh, not h-screen. `100vh` on mobile is the LARGE viewport — the height the page would have if
    // the browser's own address bar were hidden — so with the bar showing, a 100vh box is taller than
    // what you can actually see and the page scrolls by exactly that much. It reads as the app not
    // knowing it is full height. `100dvh` tracks the visible area instead, so there is nothing to scroll.
    //
    // w-full, not w-screen. `100vw` is the viewport width INCLUDING the vertical scrollbar, so the moment
    // anything makes the page scroll vertically, a 100vw box is wider than the space left for it and a
    // horizontal scrollbar appears just to accommodate the vertical one. Measured at 1280px viewport with
    // a classic scrollbar: 100vw = 1280px against a 1270px content box. `100%` resolves against the body,
    // which already excludes the scrollbar, and still lets min-w-[320px] overflow deliberately.
    <div className="relative h-dvh w-full min-w-[320px] overflow-hidden">
      <SelectedContext.Provider value={selectedContextValue}>
        <MapContext.Provider value={mapContextValue}>
          <MapSettingsContext.Provider value={settings}>
            <HistoryContext.Provider value={history}>
              {/* Filter + info panels, responsive (desktop floating cards / tablet side panel / mobile
                sheet). Wrapped in the live-data contexts they consume — only consumers re-render, so the
                filter's live-shape churn and the info panel's per-poll vehicle reads stay isolated. */}
              <DisruptionsContext.Provider value={disruptions}>
                <LiveShapesContext.Provider value={gtfsrShapeIds}>
                  <TrackerShapesContext.Provider value={trackerShapeIds}>
                    <LayoverVehiclesContext.Provider value={layoverIds}>
                      <ApproximateVehiclesContext.Provider value={sweptIds}>
                        <VehicleContext.Provider value={vehicleMapWithTrams}>
                          <ResponsiveLayout selected={selected} />
                        </VehicleContext.Provider>
                      </ApproximateVehiclesContext.Provider>
                    </LayoverVehiclesContext.Provider>
                  </TrackerShapesContext.Provider>
                </LiveShapesContext.Provider>
              </DisruptionsContext.Provider>
              <RailTrack />
              <TramTrack />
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
                  getVisibility={getVisibility}
                  layoverIds={layoverIds}
                  map={map}
                  routeMap={routeMap}
                  selectedShapeId={selectedShapeId}
                  selectedVehicleId={selectedVehicleId}
                  selectedVehicleShapeId={
                    selected.vehicle ? (selectedVehicleShapeId ?? null) : null
                  }
                  setSelected={setSelected}
                  shapeMetaMap={shapeMetaMap}
                  shapesMap={vehicleShapesMap}
                  tripShapeMap={tripShapeMap}
                  vehicleMap={vehicleMapWithTrams}
                  vehicleSuffixes={sweptSuffixes}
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
