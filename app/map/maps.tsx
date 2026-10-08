// @refresh reset
"use client";

import type { Route, RouteSchedule } from "@/types/route";

import type { ShapeDetail, ShapePath, ShapeRender } from "@/types/shape";
import type { VehicleMeta } from "@/types/vehicle";
import { StopDeparture } from "@/types/departures";
import { Feed } from "@/types/feed";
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
import { useLiveTrams } from "../lib/live-trams";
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
import { DisruptionsContext, useDisruptions } from "../hooks/useDisruptions";
import { useSync } from "../hooks/useSync";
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
import { useScheduledMarkers } from "../lib/scheduled-markers";
import { useVehicleFollow } from "../hooks/useVehicleFollow";
import { HistoryContext, useHistory } from "../hooks/useHistory";
import { useVehiclePolling } from "../hooks/useVehiclePolling";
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
  // This stop was opened from the TramTracker debug overlay (app/map/tt-stops.tsx), so the panel shows
  // only what TRAMTRACKER knows about it — its flag number and accessibility, not the GTFS direction or
  // the "#45" from the GTFS name. Same panel otherwise: same departures board, same everything.
  ttDebug?: boolean;
  // A stop the bridge has no GTFS id for, so there is no `stop` to select. Identified by its TramTracker
  // StopNo, which is what its flag number, accessibility, shelter and upcoming services all answer to.
  ttStop?: { lat: number; lon: number; name: string; stopNo: number };
  /** Every shape of the selected TRIP's merged variant, when whoever selected it already knew them.
   *
   *  Saves the lazy fetch from asking for the trip's whole ROUTE to find them. It asks for the route
   *  because a variant row stands for its group and the group had to be discovered from what was held
   *  — which was free while the only way to reach a variant row was to expand a filter row that had
   *  already fetched the route. A search hit names every shape of every variant it offers (see
   *  SearchVariant.shapeIds) and fetches nothing to render them, so for a result selected out of
   *  search the route fan-out was 76 KB to learn 20 ids it was already holding.
   *
   *  Absent means "not known" — a route-line click or a departure row has a shape and no group, and
   *  those still fall back to the route. See useSelection's lazy fetch. */
  variantShapeIds?: string[];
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

/** Which ROUTES something is running right now, by the same evidence rules as the shape sets above.
 *
 *  Coarser on purpose: a filter row has to show whether its route is running before its variants — and
 *  so its shapes — have been fetched, which for most of the list is always. The poll states each
 *  vehicle's route_id (VehicleMeta.routeId), so this needs nothing the client does not already hold. */
export const LiveRoutesContext = React.createContext<{
  gtfsr: Set<string>;
  tracker: Set<string>;
}>({ gtfsr: new Set(), tracker: new Set() });

export const MapContext = React.createContext<{
  // Feeds with ≥1 visible route (derived from hiddenIds) — gates stop/vehicle
  // visibility by mode.
  activeFeeds: Set<string>;
  // Only the stops the current feed has DROPPED. Applied to the stops source as a diff on top of
  // liveStopMap, so switching the archive on and off adds and removes 43 features rather than rebuilding
  // all 29,072. Null when the archive is off. See stopMap for the one a lookup should use.
  archivedStopMap: Map<string, Stop> | null;
  /** Load every shape of these routes — what a filter row needs when it is expanded. */
  ensureRouteShapes: (routeIds: Iterable<string>) => Promise<void>;
  /** Load detail for these shapes, and for the rest of their merged variant. */
  /** Load detail for these shapes if it isn't held, and RETURN the records — so a caller can act on
   *  them straight away rather than waiting for the re-render that publishes them. */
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
  /** The fields drawing needs, for every shape whose geometry is loaded — the list half of
   *  /api/shapes. Carries each shape's ordered stops, which is what the direction ticks are built
   *  from (see buildRouteTicks). */
  renderMeta: Map<string, ShapeRender> | null;
  routeMap: Map<string, Route> | null;
  /** When each route runs, per route_id — what a row's status dot is drawn from before its shapes
   *  have been fetched. Null until it lands; the dots are simply absent until then. */
  routeSchedules: Record<string, RouteSchedule> | null;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  /** Shape detail for whatever has been asked for so far — a selection, or an expanded filter row.
   *  Lazily filled: a shape that is not in here has simply not been looked at yet. */
  shapeDetails: Map<string, ShapeDetail>;
  // trip_ids we asked the static feed about and that have NO shape — the other half of the icon
  // suffix's tri-state (see useVehiclePolling). A trip in neither this set nor tripShapeMap hasn't
  // resolved yet, and its variant is unknown rather than "not main".
  shapelessTripIds: Set<string>;
  shapesMap: Map<string, ShapePath> | null;
  // Live and archived merged, live winning — what a lookup BY ID should answer, so an archived timeline
  // can name the places it calls at. The halves above are for drawing; this is for asking.
  stopMap: Map<string, Stop> | null;
  tripShapeMap: Map<string, string> | null;
  /** What the server resolved about each live vehicle — route, variant, run length, heading. Keyed as
   *  the vehicle map is. See types/vehicle.ts. */
  vehicleMetaMap: Map<string, VehicleMeta>;
  // The stops TramTracker serves that have no GTFS stop — not in stopMap, because there is no stop_id to
  // key them by. Searchable and selectable all the same (see app/filters/search.ts, app/map/tt-stops.tsx).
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
  // One poll for everything the app keeps current — alerts, and which routes are running.
  const sync = useSync();
  const disruptions = useDisruptions(sync.alerts);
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
    renderMeta,
    tripShapeMap,
    setTripShapeMap,
    stopMap: liveStopMap,
    ensureFeeds,
    shapeDetails: liveShapeDetails,
    ensureShapeDetails,
    ensureRouteShapes,
    routeSchedules,
  } = useMapData();
  // Persisted alongside the display settings (see filterPersist). Lazy-init from storage (client-only, so
  // no hydration concern). A stored id for a route that no longer exists is harmless — it simply matches
  // nothing — so no validation against the current routeMap is needed on load.
  const [storedHidden] = React.useState(loadHiddenRoutes);
  // The modes that were on last time. Read before anything has loaded, so the FIRST geometry request can
  // ask for what this user actually has selected rather than for the defaults — see loadActiveFeeds.
  const [storedFeeds] = React.useState(loadActiveFeeds);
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

  const activeFeeds = React.useMemo(() => {
    const feeds = new Set<string>();
    if (liveRouteMap) {
      for (const route of liveRouteMap.values()) {
        // ONLY TOGGLEABLE ROUTES GATE VISIBILITY. A route with no shape draws nothing and has no
        // checkbox, so it can never be put in hiddenIds — and counting it here kept its whole feed
        // permanently "active", fetched even with every box unticked. Replacement Bus is where it
        // showed: 18 routes, 7 with a shape, so its 11 shapeless ones held feed 714 on forever.
        if (!route.hasShape) continue;
        if (!hiddenIds.has(route.id))
          feeds.add(route.feed ?? String(route.type));
      }
    }
    return feeds;
  }, [liveRouteMap, hiddenIds]);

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
  // Shape detail: whatever has been looked up, plus the archive's own records when it is on.
  //
  // Live wins every key it has. The archive supplies only what the current feed no longer carries — a
  // withdrawn variant's headsign, pattern and stop list — which is the one thing nothing else can answer.
  const shapeDetails = React.useMemo(() => {
    const archived = shapeArchive?.detailMap;
    if (!archived?.size) return liveShapeDetails;
    const merged = new Map(archived);
    for (const [shapeId, detail] of liveShapeDetails)
      merged.set(shapeId, detail);
    // An archived shape that names a live `mergeWith` takes that shape's pattern, so the two group as
    // ONE row rather than two — the feed reissued the id, it did not withdraw the path.
    //
    // This works per route under the lazy model because the merge target is always a live shape of the
    // SAME route, and detail is fetched a route at a time: whenever an archived shape is in here with a
    // target to adopt, that target came back in the same request.
    return adoptMergeTargets(merged, liveShapeDetails) ?? merged;
  }, [liveShapeDetails, shapeArchive]);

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
    // Remembered for the NEXT load's first request. Written from the settled selection only, so a
    // first-time visitor's transient "everything is visible" placeholder is never what gets stored.
    saveActiveFeeds([...activeFeeds]);
  }, [activeFeeds, ensureFeeds, filtersSettled]);

  // ...and asked for straight away, without waiting for the routes to arrive and the filters to settle.
  // A route id alone does not say which mode it belongs to, so `activeFeeds` cannot be computed until
  // routeMap lands; the stored set is the same answer, one load earlier. DEFAULT_SHOWN_FEEDS is the
  // first-visit fallback, which is the only time it should decide what gets downloaded.
  React.useEffect(() => {
    void ensureFeeds(storedFeeds ?? DEFAULT_SHOWN_FEEDS);
  }, [storedFeeds, ensureFeeds]);

  // The route icon's "main" set — busiest pattern per (route, direction) + overrides. Shared by the
  // filter and every single-shape icon so their suffixes always agree.
  //
  // Computed over whatever detail has been LOADED, which is a route at a time now rather than the whole
  // network. The rule is per (route, direction), so a route whose shapes are all here gets exactly the
  // answer it always did; one whose aren't is simply not being asked about yet. A vehicle marker does
  // not consult this at all — its `isMain` rides on the vehicle (see types/vehicle.ts) — so the fleet
  // is never briefly mislabelled while a route loads.
  const mainShapeIds = React.useMemo(
    () => computeMainShapeIds(shapeDetails),
    [shapeDetails],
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
    shapeDetails: renderMeta,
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
      liveRouteMap && liveShapesMap && renderMeta
        ? buildRoutesGeoJSON(liveRouteMap, liveShapesMap, renderMeta)
        : null,
    [liveRouteMap, liveShapesMap, renderMeta],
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
            shapeArchive.detailMap,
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
    disruptions,
  });

  // Live vehicle positions (id → position) + their markers, polled on an interval.
  const { vehicleMap, vehicleMetaMap, markersMapRef, shapelessTripIds } =
    useVehiclePolling({
      routeMap,
      activeFeeds,
      tripShapeMap,
      setTripShapeMap,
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
  // Where every non-tram vehicle SHOULD be, recomputed server-side every 15s. Folded in below.
  const scheduled = useScheduledMarkers();
  // Teach the app the trip→shape pairs the estimates carry. The poller only learns a trip's shape from
  // the GTFS-R VEHICLE feed, so a trip nothing is reporting a position for is precisely the case it
  // never sees — and without the pair the marker has no shape, which means it vanishes as soon as any
  // route is selected (the isolation test compares variant keys) and its info panel has no journey to
  // lay out. One write per new trip; the guard makes the re-run a no-op.
  React.useEffect(() => {
    const pairs: [string, string][] = [];
    for (const estimate of [
      ...scheduled.byTripId.values(),
      ...scheduled.byVehicleId.values(),
    ])
      if (estimate.shapeId && !tripShapeMap?.has(estimate.tripId))
        pairs.push([estimate.tripId, estimate.shapeId]);
    if (pairs.length === 0) return;
    setTripShapeMap((previous) => {
      const next = new Map(previous ?? []);
      for (const [tripId, shapeId] of pairs) next.set(tripId, shapeId);
      return next;
    });
  }, [scheduled, tripShapeMap, setTripShapeMap]);
  const { vehicleMapWithTrams, sweptIds, observedIds, reportedAt } =
    React.useMemo(() => {
      // Map keys the layer draws SOLID even though their position is derived: an estimate with a live
      // observation of that vehicle behind it. They are approximations like every other entry in `swept`,
      // so the status dots and the last-updated badge treat them identically — the only thing this changes
      // is the opacity.
      //
      // Two sources, and the test differs with what the fix contributes. A schedule estimate for metro,
      // bus or V/Line is BUILT from the fix (see anchor()), so it qualifies while most of the fix is
      // still in it — the server's `observed` flag, one gain half-life. A TRAM's never is: neither the
      // TramTracker estimate here nor the schedule one the server sends (which is not anchored) uses the
      // reported position, so for a tram the question is only whether anything is still seeing it, which
      // is staleSeconds either way — `fixTrusted` below for a swept tram, the server's `observed` for a
      // scheduled one. Either way the marker measures closer to the truth than the raw fix it stands
      // next to (p50 194m against 360m for metro, 169m against 232m for a bus, 335m against 1375m for
      // V/Line; 125m against 318m for a tram), so drawing it as a guess would undersell it.
      //
      // What stays translucent: an anchor that has decayed, a tram the feed cannot see, a trip nothing
      // reports at all, and either marker of a SELECTED vehicle — there the whole point is to show the gap
      // between the estimate and the fix, and two solid markers would hide it (see the layer).
      const observed = new Set<string>();
      // Map key → when the vehicle behind it last actually REPORTED, for the gates that ask whether it has
      // gone quiet. Only the estimate-positioned entries need it; everything else carries its own fix's
      // timestamp already.
      const reported_at = new Map<string, number>();
      // The schedule-derived estimates, folded in after the trams — which is what makes TramTracker the
      // FIRST of three sources for a tram and this the second. The sweep has already put its trams in
      // `swept` (and their trips in `held`), and both passes below decline anything already there, so a
      // tram TramTracker placed keeps its estimate; a tram it didn't gets this one; and a tram neither
      // can speak for keeps the raw fix the feed reported, which is the third. When TramTracker is down
      // the first tier is simply empty and the other two carry the fleet.
      //
      // A vehicle-sourced estimate REPLACES a reported position only once that fix has gone stale, which
      // is the whole of its remit: measured against fresh fixes these sit a median ~300m out for a bus and
      // ~500m for a metro train, against ~125m for a TramTracker estimate, because a minute-resolution
      // timetable and a handful of published delays cannot match a per-stop prediction. Past
      // VEHICLES.staleSeconds the fix is worse than that — the layer stops drawing it at all past
      // hideSeconds — so a rough current estimate beats an accurate old one, and before that it doesn't.
      // For the SELECTED vehicle both are drawn, so the disagreement is visible rather than described.
      //
      // A trip-sourced estimate has no fix to wait for: GTFS-R is predicting that trip's stops while no
      // vehicle reports running it, so the estimate is the only thing there is to draw.
      const foldEstimates = (
        map: Map<string, transit_realtime.IVehiclePosition>,
        swept: Set<string>,
        /** Trips a tram the sweep placed is already running, so the trip pass below doesn't draw a
         *  second, driverless marker for a service that is on the map with a tram on it. The vehicle
         *  pass needs no equivalent — it keys off `swept` directly. */
        held: Set<string>,
      ) => {
        // `at` is what the estimates are current TO, and there are none without it — so this guard also
        // keeps the clock out of the render below.
        if (
          !scheduled.at ||
          (scheduled.byVehicleId.size === 0 && scheduled.byTripId.size === 0)
        )
          return {
            vehicleMapWithTrams: map,
            sweptIds: swept,
            observedIds: observed,
            reportedAt: reported_at,
          };
        const merged = map === vehicleMap ? new Map(map) : map;
        // When these positions were RECOMPUTED (every 15s, server-side), which is what a ghost's badge
        // counts from — the same rule as a tram's estimate, stamped with the sweep's positionsAt. The
        // badge on an estimate-positioned marker is the age of the estimate; the age of the last reported
        // position is a different fact, and the one place it belongs is the panel's chip, which reads the
        // `~feed` entry beside it (see LastUpdated).
        const timestamp = Math.floor(Date.parse(scheduled.at) / 1000);
        const selectedId = selected.vehicle?.vehicle?.id ?? null;
        for (const [vehicleId, estimate] of scheduled.byVehicleId) {
          const reported = merged.get(vehicleId);
          // A tram's entry is the sweep's business; and an estimate for a vehicle the feed has dropped
          // entirely has nothing to attach to.
          if (!reported || swept.has(vehicleId)) continue;
          const position = {
            latitude: estimate.latitude,
            longitude: estimate.longitude,
            bearing: estimate.bearing,
          };
          // THE ESTIMATE IS THE MARKER, whatever the fix's age — the same arrangement as the trams, and
          // for the same reason: measured against the next reported fix it is the closer of the two at
          // every quantile, not just the median (p50 194m against the fix's 360m for metro, 169m against
          // 232m for a bus, 335m against 1375m for V/Line; p90 685/718, 445/553, 1446/2504). It waited for
          // the fix to go stale until the estimate learned to carry that fix forward — see anchor() — at
          // which point waiting only meant drawing the worse of the two for three minutes.
          //
          // Keeping the feed entry's own fields (its trip, label, occupancy) and swapping in the estimate's
          // position and freshness, exactly as the tram pass does: the badge counts from the recompute,
          // because that is when this position was worked out. The fix's own age is one click away — the
          // `~feed` marker below, which the panel's chip reads.
          merged.set(vehicleId, { ...reported, position, timestamp });
          swept.add(vehicleId);
          if (estimate.observed) observed.add(vehicleId);
          // What the HIDE GATES have to count from. Their question is whether the vehicle has gone quiet,
          // and the entry's own timestamp can no longer answer it: that is the estimate's recompute, which
          // is fresh by construction. Without this, promoting the estimate would silently switch off the
          // finished-run and unschedulable cutoffs for every vehicle on the map.
          if (Number(reported.timestamp ?? 0) > 0)
            reported_at.set(vehicleId, Number(reported.timestamp));
          if (vehicleId === selectedId)
            merged.set(`${vehicleId}~feed`, reported);
        }
        for (const [tripId, estimate] of scheduled.byTripId) {
          if (held.has(tripId)) continue;
          const key = `sched:${tripId}`;
          merged.set(key, {
            // NO `vehicle` — nothing is reporting this trip, so there is no vehicle to name. It used to
            // carry `{ id: tripId }` to satisfy the layer's isolation test, and that leaked: everything
            // downstream reads `vehicle.id` as a FLEET NUMBER, so the panel showed a trip id in its vehicle
            // chip and went looking for the rolling stock behind it. The marker is selectable without one —
            // both sides fall back to the trip id for identity (see selectedVehicleId here and fleetNumber
            // in Vehicles), which is the only name this thing has.
            trip: {
              tripId,
              ...(estimate.routeId ? { routeId: estimate.routeId } : {}),
            },
            position: {
              latitude: estimate.latitude,
              longitude: estimate.longitude,
              bearing: estimate.bearing,
            },
            timestamp,
          });
          swept.add(key);
          // The chip must stay silent for this one. It reads the last reported POSITION — for a ghost, by
          // looking past it to the `~feed` entry beside it — and nothing has ever reported this trip's
          // position: there is no vehicle on it, which is the whole reason the marker exists. The chip
          // keys off the VEHICLE ID while the layer keys off the map key, and those differ here (the id is
          // the trip id, the key is prefixed), so the id is registered as approximate too. It then finds
          // no `${tripId}~feed` and renders nothing, instead of counting up from the recompute and
          // claiming a sighting no source made.
          swept.add(tripId);
        }
        return {
          vehicleMapWithTrams: merged,
          sweptIds: swept,
          observedIds: observed,
          reportedAt: reported_at,
        };
      };
      if (sweptTrams.byFleet.size === 0)
        return foldEstimates(vehicleMap, new Set<string>(), new Set<string>());
      const merged = new Map(vehicleMap);
      const swept = new Set<string>();
      /** The trips the sweep's trams are running — see `held` in foldEstimates. */
      const heldTrips = new Set<string>();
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
      const selectedFleetNumber = selected.vehicle?.vehicle?.id ?? null;
      for (const [fleetNumber, tram] of sweptTrams.byFleet) {
        if (!tram.routeId || tram.lat == null || tram.lon == null) continue;
        if (tram.tripId) heldTrips.add(tram.tripId);
        // THE ESTIMATE IS THE DEFAULT MARKER for a tram the sweep has placed, even when the feed reports
        // that same tram. It used to be the other way round — "a real position beats an interpolated one" —
        // and that was measured wrong: over 1365 (tram, instant) pairs, scored against a GTFS-R fix
        // timestamped at the instant in question, the estimate sat a median 125m away and the drawn fix
        // 318m, with the estimate the closer of the two in 82% of cases. The cause is structural rather
        // than incidental: the tram feed never delivers a fix fresher than 76s (median 83s, p75 94s), which
        // at Melbourne's ~16km/h door-to-door average is ~370m of travel. An accurate observation of a
        // place the tram has left loses to a current estimate of where it is.
        //
        // The estimate still joins `swept`, so it draws as a GHOST and reads as approximate everywhere
        // downstream (see approximateIds). That is the honest split: the information behind it is live —
        // which is why its status dot is live too, see statusOf — but the POSITION is derived, and the
        // marker says so.
        //
        // The reported fix is kept as a SECOND marker, solid, for the one tram the user has open: the gap
        // between observation and estimate is then visible rather than described. Only for the selection,
        // because doing it for the fleet doubles every tram marker. Its key is suffixed so the layer mounts
        // a separate marker; the vehicle id inside stays the real fleet number so a click still resolves
        // the tram's fleet data, and the markersMap collision that causes is harmless (each marker removes
        // itself on unmount — that map is only a belt-and-braces cleanup for vehicles dropping off the
        // feed). vehicleEvidence skips `~feed` keys so this duplicate can't double-count as evidence.
        //
        // Gone with the inversion: three tests that used to decide when the estimate should override the
        // fix — stale (older than VEHICLES.staleSeconds), diverged (further apart than the fix's age could
        // explain, VEHICLES.estimateSlackMetres of slack on top), and wrong-leg (the feed's heading opposed
        // to the tram's matched stop pattern, which is how route 30's persistently reverse-tagged trams
        // were caught). None of them arises now: the estimate wins unconditionally, so a late, divergent or
        // reverse-tagged fix can no longer be the marker in the first place. What they do NOT cover is the
        // mirror case — the ~3% of instants where the estimate itself is >500m out — for which the fix
        // would be the better marker. Nothing detects that yet.
        const reported = merged.get(fleetNumber);
        const position = {
          latitude: tram.lat,
          longitude: tram.lon,
          ...(tram.bearing != null ? { bearing: tram.bearing } : {}),
        };
        const estimate = {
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
          position,
          timestamp,
        };
        if (reported) {
          // DISPUTED: a reported position that passed every test we have for it has put this estimate
          // more than two stops from where we drew it, twice running (see nextDispute in the sweep). The
          // two then swap roles — the observation takes the primary marker and draws SOLID, and the
          // estimate becomes the second marker, ghosted, for the selected tram only. The estimate is the
          // better marker in general; it is not the better marker when an observation keeps insisting it
          // is somewhere else entirely, and an honestly-late position beats a confident fabrication.
          //
          // `reported` already occupies the primary key (merged starts as a copy of vehicleMap), so this
          // case adds the ghost and leaves the rest alone. A tram whose fix has vanished from the feed
          // since the sweep flagged it falls through to the no-report branch and keeps its estimate:
          // a demotion is only ever worth having while there is something to demote TO.
          if (tram.disputed) {
            if (fleetNumber === selectedFleetNumber) {
              merged.set(`${fleetNumber}~tt`, estimate);
              swept.add(`${fleetNumber}~tt`);
            }
            continue;
          }
          // Keep the feed entry's own fields (its trip, label, occupancy) and swap in the estimate's
          // position and freshness, so the age badge stops counting up from the fix behind it.
          merged.set(fleetNumber, { ...reported, position, timestamp });
          swept.add(fleetNumber);
          // SOLID while the feed's position for this tram is TRUSTED — the sweep's own verdict, not just a
          // recent timestamp (see TramSighting.fixTrusted and measureResidual, which is the test). Freshness
          // alone was the first thing tried here and it was wrong in exactly the case the sweep exists to
          // survive: route 30's entries are perfectly fresh and carry the reverse leg, so those trams read
          // as observed while the only thing observing them was junk. The verdict tests the heading, the
          // sideways distance from our own line, and whether the two agree to within two stops.
          //
          // The test is deliberately a different one from the schedule estimates' — their position is BUILT
          // from the fix, so what matters there is how much of it survives (see ANCHOR_HALF_LIFE). A tram's
          // position comes from TramTracker, which is the better source of the two (a median 125m from the
          // truth against the reported fix's 318m), and the fix only nudges it. So the question here is not
          // how much of the fix is left in the position but whether anything trustworthy has seen this tram
          // lately — and a tram the feed cannot see at all, over a hundred of them, has nothing to show.
          if (sweptTrams.byFleet.get(fleetNumber)?.fixTrusted)
            observed.add(fleetNumber);
          if (fleetNumber === selectedFleetNumber)
            merged.set(`${fleetNumber}~feed`, reported);
          continue;
        }
        swept.add(fleetNumber);
        merged.set(fleetNumber, estimate);
      }
      return foldEstimates(merged, swept, heldTrips);
    }, [vehicleMap, sweptTrams, selected.vehicle, scheduled]);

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
  //
  // THREE reasons now, not two: the schedule pass infers the same state for a tram TramTracker cannot
  // speak for — standing still on one end of the run it claims (see the layover skip in
  // scheduled-positions). Same meaning, same set, so a tram parked at Melbourne University is hidden
  // whichever source noticed.
  const layoverIds = React.useMemo(() => {
    const out = new Set<string>(scheduled.layover);
    for (const [fleetNumber, tram] of sweptTrams.byFleet)
      if (tram.atLayover || tram.awaitingRun) out.add(fleetNumber);
    return out;
  }, [sweptTrams, scheduled.layover]);

  // Trams TramTracker can place RIGHT NOW: a live board sighting with coordinates, which is exactly what
  // the merge above turns into an estimate. Its absence is the thing the layer needs — a tram in neither
  // this set nor a fresh fix is one nothing can currently locate (see the unplaceable gate in Vehicles).
  //
  // Positive signal on purpose. Were it inverted, a TramTracker outage — an empty sweep — would read as
  // "nothing can place any tram" and take the whole fleet off the map, when the honest answer is the one
  // we had before the sweep existed: draw what the feed reports.
  const placedTramIds = React.useMemo(() => {
    const out = new Set<string>();
    for (const [fleetNumber, tram] of sweptTrams.byFleet)
      if (tram.lat != null && tram.lon != null) out.add(fleetNumber);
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

  const { gtfsrShapeIds, trackerShapeIds, liveRoutes } = React.useMemo(() => {
    const { gtfsr, tracker, routes } = shapeEvidence(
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
          // The poll's own answer for the route, which needs no shape — a filter row has to know
          // whether anything is running it before its variants (and so its shapes) are fetched.
          routeId: vehicleMetaMap.get(vehicleId)?.routeId,
        };
      }),
      nowSeconds,
      VEHICLES.staleSeconds,
    );
    return {
      gtfsrShapeIds: gtfsr,
      trackerShapeIds: tracker,
      liveRoutes: routes,
    };
  }, [
    vehicleMapWithTrams,
    vehicleMetaMap,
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
      routeSchedules,
      shapesMap,
      renderMeta,
      shapeDetails,
      ensureShapeDetails,
      ensureRouteShapes,
      tripShapeMap,
      stopMap,
      liveStopMap,
      archivedStopMap: shapeArchive?.stopMap ?? null,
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
      routeSchedules,
      shapesMap,
      renderMeta,
      shapeDetails,
      ensureShapeDetails,
      ensureRouteShapes,
      tripShapeMap,
      stopMap,
      liveStopMap,
      shapeArchive,
      hiddenIds,
      getVisibility,
      zoom,
      mainShapeIds,
      shapelessTripIds,
      activeFeeds,
      vehicleMetaMap,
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
                    <LiveRoutesContext.Provider value={liveRoutes}>
                      <LayoverVehiclesContext.Provider value={layoverIds}>
                        <ApproximateVehiclesContext.Provider value={sweptIds}>
                          <VehicleContext.Provider value={vehicleMapWithTrams}>
                            <ResponsiveLayout selected={selected} />
                          </VehicleContext.Provider>
                        </ApproximateVehiclesContext.Provider>
                      </LayoverVehiclesContext.Provider>
                    </LiveRoutesContext.Provider>
                  </TrackerShapesContext.Provider>
                </LiveShapesContext.Provider>
              </DisruptionsContext.Provider>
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
                  endedIds={scheduled.ended}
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
                  unschedulableIds={scheduled.unschedulable}
                  vehicleMap={vehicleMapWithTrams}
                  vehicleMetaMap={vehicleMetaMap}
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
