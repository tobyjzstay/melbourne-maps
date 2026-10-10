import type { Route } from "@/types/route";
import type { ShapeDetail } from "@/types/shape";
import { NIGHT_ROUTE_IDS } from "@/app/lib/night-routes";
import type { VehicleMeta } from "@/types/vehicle";
import { RouteType } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings";
import maplibregl from "maplibre-gl";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { COLORS, VEHICLES } from "../constants";
import { isReplacementBus } from "../filters/groups";
import { fleetClassOf } from "../lib/fleet";
import { easeInOutQuad } from "../lib/ease";
import { Bearing, Cardinal, inPaddedBounds, toCardinal } from "../lib/geo";
import { gtfsLocalToUtcIso } from "../lib/gtfs";
import { MODES } from "../lib/modes";
import { getRouteColors } from "../lib/routes";
import { isRunning } from "../lib/live-evidence";
import { variantKeyOf, variantSuffix } from "../lib/variants";
import { getZIndex, routeZOrder, ZIndexLayer } from "../lib/z-index";
import { MapContext, MarkersMapContext, Selected } from "./maps";
import { iconBox, IconSize, RouteIcon } from "../components/RouteIcon";
import { isCompact, useCompact } from "../hooks/useLayoutMode";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { appNow, useNow } from "../hooks/useClock";

// The route badge a marker is drawn from. A finger gets the LARGE badge — 49x27px against 35x19 — since
// the badge IS the tap target, and one the size of a fingernail on a moving map is not one you can hit.
// A mouse keeps the medium badge, which is what lets the map stay legible when it is dense with vehicles.
//
// A function, not a constant, because it is read at marker-build time. It asks the same question the
// list rows ask — isCompact, i.e. narrow OR a coarse pointer — so a phone-width window gets the big
// badge whatever it is being pointed with, and the map agrees with the panels beside it. markerBox() and
// the bearing-arrow geometry read it too, so all of it moves together.
const iconSize = (): IconSize => (isCompact() ? "md" : "lg");

const MODE_COLORS: Map<string, string> = new Map(
  MODES.map((m) => [m.feed, m.color]),
);
// feed → mode pictogram name (the same roundels the filter mode headers use).
const MODE_IMAGES: Map<string, string | undefined> = new Map(
  MODES.map((m) => [m.feed, m.image]),
);

// Heading resolution, in priority order:
//  1. the feed's own position.bearing when provided — regional rail, metro and buses carry it (and it's
//     the true heading, so nothing needs inferring). Regional rail *only* has this: its live trip_ids
//     reference a service period absent from the static GTFS, so its trip→shape lookup fails.
//  2. otherwise the bearing the SERVER inferred from the trip shape's tangent at this position — trams
//     omit bearing from the feed entirely, but their trips resolve to a shape so the tangent works.
//
// (2) used to be computed here, which meant the client had to hold the geometry of every shape with a
// vehicle on it — 150 shapes the map does not otherwise draw, fetched by POST, 7.7 MB of a first load —
// purely to point ~200 tram markers the right way. The answer is the same for every client and changes
// only when the feed refreshes, so it is computed once per snapshot and arrives with the positions.
function resolveHeading(
  vehicle: transit_realtime.IVehiclePosition,
  meta: VehicleMeta | undefined,
): number | null {
  const pos = vehicle.position;
  if (!pos || (pos.latitude === 0 && pos.longitude === 0)) return null;
  // Use the feed's bearing whenever the field is present — 0 is a valid due-north value, not "unset".
  const reported = pos.bearing ?? meta?.bearing;
  return reported == null ? null : ((reported % 360) + 360) % 360;
}

function resolveRoute(
  vehicle: transit_realtime.IVehiclePosition,
  routeMap: Map<string, Route>,
  meta: VehicleMeta | undefined,
): Route | null {
  // Authoritative: a shape belongs to exactly one route (verified 1:1 in the data), so the route the
  // server resolved through this vehicle's shape is its real GTFS route_id.
  const viaShape = meta?.routeId;
  // The GTFS-R feed's trip.routeId is only a real route_id for trams/trains; buses
  // send the route *number* (short_name), which is ambiguous and not a route_id —
  // so only trust the feed value when it is itself a known route_id.
  const feedRouteId = vehicle.trip?.routeId ?? undefined;
  const routeId =
    viaShape ??
    (feedRouteId && routeMap.has(feedRouteId) ? feedRouteId : undefined);
  return routeId ? (routeMap.get(routeId) ?? null) : null;
}

type HeadingCacheEntry = {
  bearing: number | null | undefined;
  heading: number | null;
  lat: number | undefined;
  lon: number | undefined;
  shapeId: string | undefined;
};

// Viewport culling: only mount markers inside the visible bounds, padded by this
// fraction of the viewport on each side so a small pan reveals neighbours without
// waiting for the next recull (which happens on moveend).
const VIEWPORT_MARGIN = 0.25;
/** …but never by less than this, in metres. A vehicle travels up to a few hundred metres between
 *  polls, and zoomed in VIEWPORT_MARGIN is worth less than that — so the mount boundary has to be at
 *  least one poll's travel outside the visible area, or markers appear mid-view instead of gliding in
 *  from the edge. See inPaddedBounds. 500m covers 120 km/h over a 15s poll, and only binds below a
 *  ~2km-wide viewport, where nothing moves that fast anyway. */
const VIEWPORT_MARGIN_MIN_METRES = 500;
function inViewport(
  lon: number,
  lat: number,
  b: maplibregl.LngLatBounds,
): boolean {
  return inPaddedBounds(
    { latitude: lat, longitude: lon },
    {
      east: b.getEast(),
      north: b.getNorth(),
      south: b.getSouth(),
      west: b.getWest(),
    },
    { fraction: VIEWPORT_MARGIN, minMetres: VIEWPORT_MARGIN_MIN_METRES },
  );
}

export const Vehicles = React.memo(function Vehicles({
  endedIds,
  map,
  observedIds,
  placedTramIds,
  reportedAt,
  routeMap,
  tripShapeMap,
  unschedulableIds,
  shapeDetails,
  vehicleMap,
  vehicleMetaMap,
  approximateIds,
  layoverIds,
  getVisibility,
  selectedVehicleId,
  selectedShapeId,
  setSelected,
}: {
  // Vehicles whose position is an APPROXIMATION rather than a report — currently the trams supplied by
  // the TramTracker sweep, which has no GPS and places each one at its next predicted stop. Drawn
  // translucent so the map doesn't present a stop-accurate guess with the same confidence as a real fix.
  approximateIds?: Set<string>;
  /** Vehicle ids whose run the TIMETABLE says has finished — see planEnded and the finished-run gate
   *  below. Keyed by the vehicle's own id, so it covers every marker drawn for it. */
  endedIds?: Set<string>;
  /** Map key → a colour that replaces the route colour. Debug only: the TramTracker estimate markers are
   *  drawn in the same per-tram hue as their connector and reach ring, so which estimate belongs to which
   *  reported marker is readable at a glance instead of inferred from proximity. */
  getVisibility: (id: string) => boolean;
  // Trams TramTracker reports parked at a layover, by FLEET NUMBER — waiting at a terminus to start a run
  // rather than running one (see TramSighting.atLayover). Hidden unless selected, like the filters below.
  layoverIds?: Set<string>;
  map: maplibregl.Map | null;
  /** Map keys drawn from an estimate that still rests MAINLY on the vehicle's own reported position (see
   *  observedIds in maps.tsx). They are in `approximateIds` like any other estimate — the dots and the
   *  badge treat them the same — but they are drawn SOLID rather than as ghosts: there is an observation
   *  of this vehicle underneath, carried along its own route, and it measures closer than the fix it came
   *  from. Translucency is reserved for a position with no observation behind it, and for either of a
   *  selected vehicle's two markers, where the contrast between them is the point. */
  observedIds?: Set<string>;
  /** Fleet numbers TramTracker can place right now — see placedTramIds in maps.tsx. A tram that is in
   *  neither this set nor a fresh fix is hidden from the browse view: nothing can say where it is. */
  placedTramIds?: Set<string>;
  /** Map key → when the vehicle behind that marker last actually REPORTED a position, in seconds. An
   *  estimate-positioned marker carries the estimate's recompute time instead (that is when the position
   *  was worked out), which is no use to the gates below: they ask whether the VEHICLE has gone quiet,
   *  and only its own reports answer that. See reportedAt in maps.tsx. */
  reportedAt?: Map<string, number>;
  routeMap: Map<string, Route> | null;
  // A selected route/variant (no pinned vehicle): show only the vehicles running that variant, matched by
  // this shape's pattern rather than the shape itself — see selectedVariantKey below.
  selectedShapeId: string | null;
  // A pinned vehicle: shows THAT marker and nothing else. Null here and in selectedShapeId → normal
  // browse view.
  selectedVehicleId: string | null;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  /** Only for the SELECTED shape's variant key, below — a selection can name a shape no vehicle is on,
   *  so that one key can't come from the per-vehicle resolution. Nothing about drawing a marker reads
   *  it any more, which is why it is absent from the guard below. */
  shapeDetails: Map<string, ShapeDetail> | null;
  tripShapeMap: Map<string, string> | null;
  /** Vehicle ids whose trip is absent from the static feed — no plan and no shape, so nothing can date
   *  their run. See the unschedulable gate below and `unschedulable` in app/api/scheduled-positions.ts. */
  unschedulableIds?: Set<string>;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  /** The server's own resolution for each vehicle — route, variant, run length, heading (see
   *  types/vehicle.ts). Keyed as vehicleMap is. */
  vehicleMetaMap: Map<string, VehicleMeta>;
}) {
  const { activeFeeds, shapelessTripIds } = React.useContext(MapContext);
  const {
    fleetClasses,
    networkModes,
    nightMode,
    showVehicles,
    showVehicleUpdated,
  } = React.useContext(MapSettingsContext);
  const headingCache = React.useRef(new Map<string, HeadingCacheEntry>());

  // ─── Bearing arrows follow the map's rotation ────────────────────────────────
  // Each arrow is a DOM child of its marker, so it is drawn in SCREEN space while the heading it shows
  // is a compass bearing — see screenAngle. Turning the map therefore has to re-place every arrow.
  //
  // Done imperatively, off the markers themselves, rather than by threading the bearing through props:
  // a rotation is a per-frame event and there are several hundred markers, so re-rendering them all for
  // it would cost ~400 React updates a frame to move one child element each. The heading each arrow
  // needs is already on the element (dataset.heading).
  //
  // Keyed off `move` rather than `rotate` so every path that can change the bearing is covered —
  // dragging, keyboard, and a programmatic easeTo/jumpTo alike — with the comparison below making it a
  // no-op for the pans and zooms that leave the bearing alone.
  const lastArrowBearing = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!map) return;
    const sync = () => {
      const bearing = map.getBearing();
      if (bearing === lastArrowBearing.current) return;
      lastArrowBearing.current = bearing;
      reorientBearingArrows(bearing);
    };
    sync();
    map.on("move", sync);
    return () => {
      map.off("move", sync);
    };
  }, [map]);

  // Recomputed on moveend so we only render markers inside the current viewport.
  const [viewport, setViewport] =
    React.useState<maplibregl.LngLatBounds | null>(null);
  React.useEffect(() => {
    if (!map) return;
    const update = () => setViewport(map.getBounds());
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
    };
  }, [map]);

  // Coarse app clock (state, not Date.now() in render) so idle vehicles get hidden as time passes even
  // without a fresh poll — see the completed-journey filter in the render below.
  const now = useNow(30_000);

  // Tick the "last updated" badges without re-rendering React — a single shared
  // interval over just the on-screen markers. The tick fires every second, but each
  // badge's text is only *written* when its formatted value changes, so a badge
  // under a minute updates every second and one at/over a minute updates only when
  // the minute rolls over (the per-second check is a near-free string compare). The
  // interval only exists while the badge is enabled — turning it off clears it.
  React.useEffect(() => {
    if (!showVehicleUpdated) return;
    const id = setInterval(() => {
      const now = Math.floor(appNow() / 1000);
      document
        .querySelectorAll<HTMLElement>(".vehicle-updated")
        .forEach((el) => {
          const ts = Number(el.dataset.ts);
          if (!ts) return;
          const text = formatAge(now - ts);
          if (el.textContent !== text) el.textContent = text;
        });
    }, 1000);
    return () => clearInterval(id);
  }, [showVehicleUpdated]);

  // Vehicle markers toggled off, or nothing visible (all modes/zones unchecked) →
  // render no markers at all. This unmounts every Marker (removing its MapLibre
  // marker) and skips the per-vehicle resolve work that otherwise runs on every 5s
  // poll even with all vehicles hidden.
  // EXCEPTION: an explicitly-selected vehicle is always shown — with the master toggle off or its
  // mode unchecked — so selecting a vehicle (from search, a departure, etc.) still reveals where it
  // is. The per-vehicle visibility gate below then isolates the layer to just that one marker.
  if (selectedVehicleId == null && (!showVehicles || activeFeeds.size === 0))
    return null;

  // Variant key of the selected ROUTE/VARIANT's shape (its merge group, else its pattern). null when
  // nothing/ungroupable is selected. Every shape sharing this key belongs to the same (possibly merged)
  // variant, so all of its vehicles show — across service-period reissues AND the express/all-stops
  // shapes we merged. A selected VEHICLE does not pin a key: see `visible` below.
  const selectedVariantKey =
    selectedShapeId != null && shapeDetails
      ? variantKeyOf(selectedShapeId, shapeDetails)
      : null;

  return (
    <>
      {/* headingCache (read/written below) is an intentional cross-render memo of resolved headings,
          keyed by vehicle + position — it saves recomputing ~1000 headings on every pan/zoom re-render
          (positions unchanged). A deliberate render cache, hence the ref-in-render suppression. */}
      {/* eslint-disable-next-line react-hooks/refs */}
      {Array.from(vehicleMap).map(([vehicleId, vehicle]) => {
        // Only the route map, now: everything else a marker needs about its vehicle arrives with the
        // vehicle. This used to require the shape metadata for all ~12k shapes and the geometry of every
        // shape with a vehicle on it, so the entire fleet stayed invisible until both had landed.
        if (!map || !routeMap || !tripShapeMap) return null;
        const vehicleMeta = vehicleMetaMap.get(vehicleId);
        const lat = vehicle.position?.latitude;
        const lon = vehicle.position?.longitude;
        // Reject missing OR out-of-range coordinates: the feed occasionally emits a garbage/swapped
        // position (e.g. a longitude in the latitude slot, >90), which would crash marker.setLngLat
        // ("Invalid LngLat latitude value") mid-animation and take down the whole map. Drop the vehicle
        // instead — it reappears once it reports a sane position.
        if (
          lat == null ||
          lon == null ||
          !Number.isFinite(lat) ||
          !Number.isFinite(lon) ||
          lat < -90 ||
          lat > 90 ||
          lon < -180 ||
          lon > 180
        )
          return null;
        // Viewport culling FIRST — off-screen vehicles skip route/heading resolution
        // and never mount a MapLibre marker, so only on-screen markers are positioned
        // each frame. This is the main lever against pan/zoom lag with ~1000 vehicles.
        if (viewport && !inViewport(lon, lat, viewport)) return null;
        // The explicitly-selected vehicle is always shown at its current position — the hide filters
        // below are for decluttering the browse view, so selecting an upcoming departure (whose vehicle
        // the feed may have already assigned to that future trip) must still reveal where it is now.
        // WHICH VEHICLE this marker is, for the selection tests below — not which KEY it is drawn
        // under. The two differ for the last-seen marker a selection draws (`~feed`/`~tt`, the same
        // vehicle as its plain key) and for a schedule ghost, which has no vehicle at all and is known
        // by its trip. Comparing the KEY would show the chosen position and silently drop the
        // last-seen one beside it. Matches selectedVehicleId in maps.tsx, which falls back the same
        // way.
        const fleetNumber =
          vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? vehicleId;
        const isSelected =
          selectedVehicleId != null && fleetNumber === selectedVehicleId;
        // Parked at a layover between runs — present in the data, but not in service. Left out of the
        // browse view for the same reason as the two filters below: it's a marker that will sit on a
        // terminus unmoving, several deep at the busy ones. Selection still shows it, so searching a
        // fleet number finds a tram sitting in a layover exactly like one out on the road.
        // Is it running at all? One rule, shared with the status dots so a dot can never claim a vehicle
        // this layer declines to draw — see app/lib/live-evidence.ts for the three cases it covers
        // (parked at a layover, unidentifiable, or a phantom stamped before its trip starts) and why the
        // presentational gates below are deliberately not among them.
        //
        // Hidden from the browse view only: search indexes the vehicle map rather than what the layer
        // drew, so such a vehicle stays findable and selecting it reveals it.
        // When this VEHICLE last reported — the thing every "has it gone quiet" test below has to count
        // from. For a marker drawn at an estimate that is not the entry's own timestamp, which is the
        // recompute; the vehicle's own fix is carried alongside instead (see reportedAt).
        const reportedSeconds =
          reportedAt?.get(vehicleId) ??
          (vehicle.timestamp != null ? Number(vehicle.timestamp) : null);
        const updatedMs =
          reportedSeconds != null ? reportedSeconds * 1000 : null;
        if (
          !isSelected &&
          !isRunning({
            tripId: vehicle.trip?.tripId,
            startDate: vehicle.trip?.startDate,
            startTime: vehicle.trip?.startTime,
            timestampSec:
              vehicle.timestamp != null ? Number(vehicle.timestamp) : null,
            sweptLive: false,
            atLayover: layoverIds?.has(fleetNumber) ?? false,
          })
        )
          return null;
        const { startDate, startTime } = vehicle.trip ?? {};
        const startIso =
          startDate && startTime
            ? gtfsLocalToUtcIso(startDate, startTime)
            : null;
        const startMs = startIso ? Date.parse(startIso) : null;
        // ...and drop vehicles whose journey finished long ago and have gone quiet. End ≈ start + the
        // pattern's scheduled duration; hide once we're hideSeconds past that AND the vehicle has stopped
        // reporting (staleSeconds). The stale guard is deliberate: a vehicle still MID-JOURNEY — even one
        // whose position hasn't updated in minutes, or one running late past its scheduled end — keeps
        // rendering (either now is still before its end, or it's still reporting), and a new journey
        // (fresh start/reports) resets both checks.
        const durationSec = vehicleMeta?.durationSec;
        const endMs =
          startMs != null && durationSec ? startMs + durationSec * 1000 : null;
        if (
          !isSelected &&
          endMs != null &&
          updatedMs != null &&
          now - endMs > VEHICLES.hideSeconds * 1000 &&
          now - updatedMs > VEHICLES.staleSeconds * 1000
        )
          return null;
        // ...and the same rule again, asked of the TIMETABLE instead of the shape metadata. The cutoff
        // above can only fire where a duration resolves, so a trip whose shape doesn't — a live-only
        // trip id absent from the static feed, `vic:02SUY:_:R:vpt._Sunbury_Z358_20260917` being one
        // running the night this was written — had no end at all, and its marker could not be dropped
        // however old its fix got. The schedule pass answers from the trip's own stop_times, allowing
        // for the lateness GTFS-R publishes, and hands over the runs it has seen finish (see planEnded).
        //
        // Both halves are still required: the run is over AND the vehicle has stopped reporting. A
        // service running late past its booked end keeps its marker for as long as it keeps reporting,
        // which is the whole point of the pairing — the timetable decides when a run is due to be over,
        // the vehicle decides whether it is still speaking for itself.
        if (
          !isSelected &&
          endedIds?.has(fleetNumber) &&
          updatedMs != null &&
          now - updatedMs > VEHICLES.staleSeconds * 1000
        )
          return null;
        // ...and the residue neither of those two can judge: a run NOTHING can date. Its trip is absent
        // from the static feed, so there is no plan to reach the end of and no shape to take a duration
        // from — PTV runs some services under a live-only trip id, and on 18 Sep 2026 the two Sunbury
        // HCMTs (sets E038 and E060, ids like `vic:02SUY:_:R:vpt._Sunbury_Z358_20260917`) were exactly
        // that: no static Sunbury trip departs at their stated time in any service period, so
        // resolveTripId rightly refuses to guess one and every schedule-based test above is blind.
        //
        // The age of the fix is then the only evidence there is, so it is used alone — and held to the
        // longer cutoff, hideSeconds rather than staleSeconds, because unlike the tests above it has no
        // second opinion behind it. Those two sat on 40-minute-old positions until this existed.
        if (
          !isSelected &&
          unschedulableIds?.has(fleetNumber) &&
          endMs == null &&
          updatedMs != null &&
          now - updatedMs > VEHICLES.hideSeconds * 1000
        )
          return null;
        // Only render vehicles we can attribute to a real GTFS route — never a
        // fabricated route_id. Unmatched vehicles are almost always mid-resolution
        // (their trip_id is still being fetched → shape → route) and appear a
        // moment later; the rest are live trips absent from the static GTFS.
        const feedRoute = resolveRoute(vehicle, routeMap, vehicleMeta);
        if (!feedRoute) return null;
        // TRAMTRACKER WINS ON WHAT THIS TRAM IS RUNNING. Its headboard is the number on the front of the
        // tram — what a rider reads — and it changes at the moment the tram takes up the next run, while
        // GTFS-R can still have it on the one it just finished.
        //
        // On a disagreement the marker becomes the headboard's route OUTRIGHT: badge, colour, variant
        const route = feedRoute;
        // Night Network view: only vehicles on night routes, and drawn night-colour.
        if (nightMode && !NIGHT_ROUTE_IDS.has(route.id)) return null;
        // The class filter, when one is set: draw ONLY the classes asked for. A vehicle whose class no
        // roster claims — every bus, and any id outside the tables — goes too: asking for Z3s and being
        // shown a screen of vehicles that merely aren't known not to be Z3s is not the filter anyone
        // meant. A selected vehicle is always drawn, like every other browse gate here.
        if (
          !isSelected &&
          fleetClasses.size > 0 &&
          !fleetClasses.has(fleetClassOf(route.type, fleetNumber) ?? "")
        )
          return null;
        // The trip's shape, else the one the sweep matched. tripShapeMap is built from the metadata's
        // representative trips and grown by the vehicle poller, which only walks the GTFS-R feed — so a
        // tram the feed cannot see never has an entry, and resolving through that map alone left it with
        // no shape at all. It still DREW, because browse visibility keys off the route; but selecting its
        // variant hid it, because the isolation test below compares variant keys and a missing shape has
        // none. Route 82 is entirely sweep-only, so selecting any of its variants emptied the map.
        //
        const shapeId =
          (vehicle.trip?.tripId
            ? tripShapeMap.get(vehicle.trip.tripId)
            : undefined) ??
          undefined;
        const bearing = vehicle.position?.bearing;
        const cached = headingCache.current.get(vehicleId);
        let heading: number | null;
        if (
          cached &&
          cached.shapeId === shapeId &&
          cached.lat === lat &&
          cached.lon === lon &&
          cached.bearing === bearing
        ) {
          heading = cached.heading;
        } else {
          heading = resolveHeading(vehicle, vehicleMeta);
          headingCache.current.set(vehicleId, {
            shapeId,
            lat,
            lon,
            bearing,
            heading,
          });
        }
        const vehicleKind = vehicleMeta?.kind;
        // A known suffix wins: a tram from the TramTracker sweep carries no trip by construction (the
        // sweep can't identify one), so the heuristic below would brand every one of them a variant —
        // but its headboard states the running variant outright, so it's passed in instead.
        //
        // Otherwise: a trip that RESOLVED to no shape has no known variant, and defaults to the variant
        // suffix ("a" for trams) rather than main — the main route's shape almost always resolves, so a
        // run that doesn't is more likely an off-schedule variant/detour.
        //
        // But only once we've actually asked. A trip we haven't resolved YET is unknown, not "not main":
        // at startup every vehicle is briefly in that state, which flashed "<route>a" across the fleet
        // for the round-trip it takes trip→shape resolution to land. `shapelessTripIds` is the answer to
        // "we asked and there is no shape"; anything in neither map is still in flight and gets no
        // suffix until it lands. Matches the info panel and the search rows.
        const tripId = vehicle.trip?.tripId;
        const shapeResolved =
          !!shapeId || (!!tripId && shapelessTripIds.has(tripId));
        // The headboard half of this is gone with TramTracker: a tram's displayed variant was the one
        // thing that could state "3a" rather than "3", and GTFS-R states a trip, not a headboard. What
        // is left is the shape's own answer, the same one every other mode uses.
        const suffix =
          // `isMain` comes with the vehicle (see types/vehicle.ts). It used to be looked up in
          // mainShapeIds, a set derived from the metadata for all ~12k shapes — which meant a tram
          // badge could not be right until that whole payload had landed, and read "<route>a" until it
          // did. Absent still means NOT KNOWN, so the suffix waits rather than guessing.
          (shapeResolved && vehicleMeta?.isMain != null
            ? variantSuffix(vehicleKind, route.type, vehicleMeta.isMain)
            : "");
        const routeFeed = route.feed ?? String(route.type);
        // Hide vehicles whose mode has no visible routes (mode fully unchecked) — but never the
        // selected vehicle, which stays visible even with its mode (or the master toggle) off.
        if (!isSelected && !activeFeeds.has(routeFeed)) return null;
        // NOTHING CAN PLACE THIS TRAM. Its last GTFS-R fix has gone stale — past staleSeconds a position
        // says where the tram WAS, not where it is — and TramTracker has no live sighting to draw an
        // estimate from instead, so both sources are silent about where it is now. Tram 6025 named this
        // one: a single fix 90s after its 00:41 departure, its last board sighting in the same minute,
        // and a marker still sitting on that point 23 minutes later. It was not alone — 25 of the 38
        // trams in the feed were in that state at 01:05, their fixes between 4 and 60 minutes old.
        //
        // Trams ONLY, because only trams have a second source that can say "I cannot see it". For a bus
        // or a train a quiet feed is all there is, so a vehicle still mid-journey keeps rendering — that
        // is the finished-and-quiet cutoff above, and it stays their rule.
        //
        // This is the same state vehicleEvidence already declines to call live (neither gtfsr nor
        // tracker), so the route's status dot has never claimed such a tram; this stops the MAP claiming
        // it. Hidden from the browse view only, like the layover and finished gates — selecting or
        // searching the fleet number still reveals it, badge and all, showing how old the fix is.
        if (
          !isSelected &&
          route.type === RouteType.Tram &&
          placedTramIds != null &&
          placedTramIds.size > 0 &&
          !placedTramIds.has(fleetNumber) &&
          updatedMs != null &&
          now - updatedMs > VEHICLES.staleSeconds * 1000
        )
          return null;
        // A selection isolates the map to this route drawn in its OWN colour (matching the selected-route
        // line highlight, which always uses the route colour), so the service-network / Night-Network
        // single-colour override is dropped for the shown (selected) markers. Browse view keeps the overlay.
        const isolating = selectedVehicleId != null || selectedShapeId != null;
        const networkColor = isolating
          ? undefined
          : nightMode
            ? COLORS.night
            : // Rail-replacement buses sit in the metro-train feed but aren't part of that network — keep
              // their own colour so the service-network overlay doesn't paint them as trains.
              networkModes.has(routeFeed) && !isReplacementBus(route)
              ? MODE_COLORS.get(routeFeed)
              : undefined;
        // Selection overrides browse visibility (like the stops/ticks), and WHICH selection it is decides
        // how far it reaches:
        //
        //   a VEHICLE → that marker alone. Picking one tram is a question about that tram, so the map
        //     answers about that tram; its variant-mates are noise around the thing you asked for.
        //     (This briefly fanned out to the variant as well, on the reasoning that route 59's two
        //     mains are one row in the filter so isolating hides trams the list counts as the same
        //     variant — but that argument is about a ROUTE selection, which is the case below.)
        //   a ROUTE/VARIANT → every vehicle running that variant, matched on the selected shape's
        //     variant key (its merge group or pattern) rather than the shape itself, so it catches
        //     service-period reissues AND the express/all-stops shapes merged into one variant.
        //   neither → browse.
        const onSelectedVariant =
          selectedVariantKey != null &&
          vehicleMeta?.variantKey === selectedVariantKey;
        const visible = isSelected
          ? true
          : selectedVehicleId != null
            ? false
            : selectedShapeId != null
              ? shapeId === selectedShapeId || onSelectedVariant
              : getVisibility(route.id);
        // Hidden markers are UNMOUNTED, not CSS-hidden. A mounted MapLibre marker is re-projected every
        // frame during a pan/zoom (subpixelPositioning), and it has no idea it's visually hidden — so
        // keeping ~1000 hidden markers mounted (e.g. while a single vehicle is selected) made panning
        // lag. Returning null removes the marker outright; when it becomes visible again it remounts
        // fresh at its current position (a jump — which is exactly what a reveal should do).
        if (!visible) return null;
        return (
          <Marker
            approximate={approximateIds?.has(vehicleId) ?? false}
            heading={heading}
            key={vehicleId}
            networkColor={networkColor}
            // GHOSTED, because this position is derived — solid only while it stands ALONE for the
            // vehicle AND a fresh fix is still behind it (see observedIds: a placement is `observed`
            // exactly while enough of the fix it was built from survives). Selecting draws that fix
            // beside it, and then the estimate goes back to being a ghost so the two can be told
            // apart — the real reported position is the solid one of the pair.
            observed={(observedIds?.has(vehicleId) ?? false) && !isSelected}
            onClick={() => setSelected({ vehicle })}
            route={route}
            suffix={suffix}
            vehicle={vehicle}
          />
        );
      })}
    </>
  );
});

function Marker({
  onClick,
  route,
  vehicle,
  heading,
  suffix,
  networkColor,
  approximate,
  observed,
}: {
  /** Debug colour that wins over both the night-network colour and the route's own. */
  // Position is an approximation, not a report — see Vehicles' approximateIds.
  approximate: boolean;
  heading: number | null;
  networkColor?: string;
  /** The approximation is the vehicle's own reported position carried forward, so it is drawn solid —
   *  see Vehicles' observedIds. */
  observed: boolean;
  onClick: () => void;
  route: Route;
  suffix: string;
  vehicle: transit_realtime.IVehiclePosition;
}) {
  const { map } = React.useContext(MapContext);
  const {
    showVehicleId,
    showVehicleLabel,
    showVehicleType,
    showVehicleUpdated,
  } = React.useContext(MapSettingsContext);
  const markersMap = React.useContext(MarkersMapContext);
  const markerRef = React.useRef<maplibregl.Marker | null>(null);
  const renderedSuffixRef = React.useRef<string | null>(null);
  /** The route the badge currently SHOWS, which is not always the route the vehicle is on — see the
   *  rebuild test below. */
  const renderedRouteRef = React.useRef<string | null>(null);
  const renderedDisplayRef = React.useRef<[boolean, boolean, IconSize]>([
    false,
    false,
    "md",
  ]);
  // Subscribed, not just read: a marker is imperative DOM built in the effect below, so crossing the
  // breakpoint (or switching a device emulator on) has to re-render this component to get the badge
  // redrawn. The value itself still comes from iconSize(), which the geometry helpers share.
  const compact = useCompact();
  const onClickRef = React.useRef(onClick);
  React.useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  // Remove the MapLibre marker from the map when this component unmounts
  // (mode disabled, or vehicle dropped from feed).
  React.useEffect(() => {
    return () => {
      markerRef.current?.remove();
      markerRef.current = null;
    };
  }, []);

  const { id, longName } = route;
  const { position, timestamp } = vehicle;
  const { latitude, longitude } = position ?? {};
  const vehicleId = vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? id;
  const { color, textColor } = getRouteColors(route);
  const stale =
    // Staleness against the APP clock (position older than staleSeconds), so a frozen snapshot judges
    // its own positions rather than calling every one of them days old. Intentionally reads the clock in
    // render — it's re-evaluated on each 5s vehicle poll re-render, which is the only cadence staleness
    // needs.
    Math.floor(appNow() / 1000) - Number(timestamp ?? 0) >
    VEHICLES.staleSeconds;
  // A stale vehicle keeps its real route/network colour untouched — the only staleness cue is the
  // last-updated badge turning grey (see renderLastUpdated). Recolouring the marker itself threw away
  // route identity and made every stale marker impersonate the one route that is genuinely grey (58).
  const effectiveColor = networkColor ?? color;
  const effectiveTextColor = networkColor ? COLORS.white : textColor;

  // Vehicle-type pictogram: the mode roundel (by route_type/feed) shown at the
  // marker's bottom-left corner — the same pictograms the filter mode headers use.
  const modeImage = MODE_IMAGES.get(route.feed ?? String(route.type));
  const pictogram =
    showVehicleType && modeImage ? `/pictograms/${modeImage}.svg` : null;

  React.useEffect(() => {
    if (
      !map ||
      !markersMap?.current ||
      latitude === undefined ||
      longitude === undefined
    )
      return;

    const zIndex = getZIndex(
      routeZOrder(id),
      stale ? ZIndexLayer.MARKER_STALE : ZIndexLayer.MARKER,
    );

    if (latitude === 0 && longitude === 0) return; // null island

    let markerContent =
      markerRef.current?.getElement() as HTMLDivElement | null;
    const size = iconSize();
    // Rebuilding the badge markup is the only way to resize it, so the size joins the display toggles as
    // something worth rebuilding for. Wiping innerHTML also drops the pictogram, age pill and bearing
    // arrow, which the render* calls below put back at geometry derived from the new box.
    const displayChanged =
      showVehicleId !== renderedDisplayRef.current[0] ||
      showVehicleLabel !== renderedDisplayRef.current[1] ||
      size !== renderedDisplayRef.current[2];
    if (!markerContent) {
      markerContent = document.createElement("div");
      markerContent.className = "vehicle-marker";
      markerContent.innerHTML = renderToStaticMarkup(
        <RouteIcon
          route={route}
          showVehicleId={showVehicleId}
          showVehicleLabel={showVehicleLabel}
          size={size}
          suffix={suffix}
          vehicle={vehicle.vehicle}
        />,
      );
      markerContent.style.cursor = "pointer";
      const routeFeed = route.feed ?? String(route.type);
      markerContent.style.backgroundColor = routeFeed;
      if (longName) markerContent.title = longName;
      renderedSuffixRef.current = suffix;
      renderedRouteRef.current = id;
      renderedDisplayRef.current = [showVehicleId, showVehicleLabel, size];
    } else if (
      suffix !== renderedSuffixRef.current ||
      // THE ROUTE can change under a marker that keeps its identity, and the badge is markup: built
      // once at creation and then only patched for colour, heading and age. A vehicle id outlives the
      // run it is on, so a tram that finishes a 96 and starts an 11 kept reading 96 until it dropped
      // off the feed entirely. Nothing else in this test noticed, because for trams it could not: every
      // tram route shares one colour, so `effectiveColor` is identical across the change, and the
      // suffix ("" → "") usually is too.
      //
      // Time travel is where it becomes loud rather than occasional — moving the picker re-routes much
      // of the fleet at once. Tram 6019 at 20:01 on 11 Sep was drawn at its archived position, on its
      // archived line, with its panel reading 96 East Brunswick, and a badge reading 11: the route it
      // is running tonight.
      id !== renderedRouteRef.current ||
      displayChanged
    ) {
      // Suffix resolved after initial render, the route changed, or a display toggle did — rebuild the
      // inner HTML. renderMarkerColor and renderBearingArrow (called below) restore colors and the arrow.
      markerContent.innerHTML = renderToStaticMarkup(
        <RouteIcon
          route={route}
          showVehicleId={showVehicleId}
          showVehicleLabel={showVehicleLabel}
          size={size}
          suffix={suffix}
          vehicle={vehicle.vehicle}
        />,
      );
      // The hover title names the route too, so it goes stale the same way.
      if (longName) markerContent.title = longName;
      renderedSuffixRef.current = suffix;
      renderedRouteRef.current = id;
      renderedDisplayRef.current = [showVehicleId, showVehicleLabel, size];
    }

    markerContent.style.zIndex = String(zIndex);

    renderMarkerColor(markerContent, effectiveColor, effectiveTextColor);
    renderBearingArrow(markerContent, heading, effectiveColor, map.getBearing());
    renderVehicleType(markerContent, pictogram);
    renderLastUpdated(
      markerContent,
      showVehicleUpdated ? Number(timestamp ?? 0) : 0,
      stale,
    );

    if (!markerRef.current) {
      // subpixelPositioning keeps the marker at its exact projected position at all
      // times. Without it, maplibre rounds the position to whole pixels on moveend,
      // so every marker jumps up to ~1px the instant a pan/zoom stops.
      markerRef.current = new maplibregl.Marker({
        element: markerContent,
        subpixelPositioning: true,
      })
        .setLngLat([longitude, latitude])
        .addTo(map);
      markerContent.addEventListener("click", (e) => {
        e.stopPropagation();
        onClickRef.current();
      });
    } else {
      updateMarker(
        markerRef.current,
        markerContent,
        zIndex,
        latitude,
        longitude,
      );
    }

    // Translucent for an APPROXIMATED position (a TramTracker-sweep tram placed at its next predicted
    // stop rather than a reported one). Goes through MapLibre rather than the element's own style,
    // because Marker owns element.style.opacity — it rewrites it every frame for terrain occlusion, so
    // setting it directly is silently reverted. Reapplied each pass, since a tram can gain or lose a
    // GTFS-R fix between polls and the marker element is reused across both.
    // Translucent for a position nothing observed. An anchored one is an observation of THIS vehicle
    // moved along its own route, so it reads as solid — see observedIds.
    markerRef.current.setOpacity(approximate && !observed ? "0.8" : undefined);

    markersMap.current.set(vehicleId, [markerRef.current]);
    // onClick is intentionally excluded — the click handler reads onClickRef, so a
    // new onClick identity each render must NOT re-run this effect (it would redo
    // ~400 marker DOM updates on every selection). Real changes come via the
    // vehicle's own data below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    approximate,
    observed,
    compact,
    effectiveColor,
    effectiveTextColor,
    heading,
    latitude,
    longitude,
    map,
    markersMap,
    pictogram,
    id,
    longName,
    showVehicleId,
    showVehicleLabel,
    showVehicleUpdated,
    stale,
    suffix,
    timestamp,
    vehicleId,
  ]);

  return null;
}

const updateMarker = (
  marker: maplibregl.Marker,
  markerContent: HTMLElement,
  zIndex: number,
  endLat: number,
  endLng: number,
) => {
  markerContent.style.zIndex = String(zIndex);
  if (endLat === 0 && endLng === 0) return; // null island

  const startLL = marker.getLngLat();
  if (startLL.lat === endLat && startLL.lng === endLng) return; // no movement

  const startTime = performance.now();
  const startLat = startLL.lat;
  const startLng = startLL.lng;
  requestAnimationFrame((timestamp) => {
    stepAnimationPosition(
      marker,
      startTime,
      timestamp,
      startLat,
      startLng,
      endLat,
      endLng,
    );
  });
};

function stepAnimationPosition(
  marker: maplibregl.Marker,
  startTime: number,
  timestamp: number,
  startLat: number,
  startLng: number,
  endLat: number,
  endLng: number,
) {
  const elapsed = timestamp - startTime;
  const progress = Math.min(elapsed / VEHICLES.animationMs, 1);
  const eased = easeInOutQuad(progress);

  const lat = startLat + (endLat - startLat) * eased;
  const lng = startLng + (endLng - startLng) * eased;
  marker.setLngLat([lng, lat]);

  if (progress < 1)
    requestAnimationFrame((next) =>
      stepAnimationPosition(
        marker,
        startTime,
        next,
        startLat,
        startLng,
        endLat,
        endLng,
      ),
    );
}

// ─── Marker color override ────────────────────────────────────────────────

function renderMarkerColor(
  markerContent: HTMLElement,
  bgColor: string,
  fgColor: string,
) {
  const iconEl = markerContent.firstElementChild as HTMLElement | null;
  if (!iconEl) return;
  iconEl.style.backgroundColor = bgColor;
  iconEl.style.color = fgColor;
  // The shared Icon carries an inline mr-1 (for use in text lists); on the map it
  // must be zero so the flex wrapper is exactly the icon width and the bearing
  // pieces centre on the marker's visual centre rather than 2px off.
  iconEl.style.marginRight = "0";
}

// ─── Vehicle-type pictogram ────────────────────────────────────────────────

const PICTOGRAM_SIZE = 16; // px, square (the roundels have a 1:1 viewBox)

// Append/update/remove the mode pictogram <img>, straddling the marker's
// bottom-right corner (its centre sits on the corner, so it reads as a badge).
function renderVehicleType(markerContent: HTMLElement, src: string | null) {
  let el = markerContent.querySelector(
    ".vehicle-pictogram",
  ) as HTMLImageElement | null;
  if (!src) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("img");
    el.className = "vehicle-pictogram absolute";
    el.alt = "";
    el.style.width = `${PICTOGRAM_SIZE}px`;
    el.style.height = `${PICTOGRAM_SIZE}px`;
    markerContent.appendChild(el);
  }
  if (el.dataset.src !== src) {
    el.src = src;
    el.dataset.src = src;
  }
  // Centre on the bottom-right corner (width, height): left/top are the element's
  // top-left, hence the -SIZE/2 offsets. The element is exactly PICTOGRAM_SIZE, so
  // the centre lands on the corner regardless of the value above.
  el.style.left = `${markerBox().width - PICTOGRAM_SIZE / 2}px`;
  el.style.top = `${markerBox().height - PICTOGRAM_SIZE / 2}px`;
}

// ─── Last-updated badge ─────────────────────────────────────────────────────

// Seconds under a minute, else whole minutes ("5s", "45s", "2m").
function formatAge(seconds: number): string {
  const s = Math.max(0, seconds);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m`;
}

const LIVE_PILL_BG = "rgba(0, 0, 0, 0.80)"; // black at 0.8
const STALE_PILL_BG = "rgba(112, 115, 114, 0.80)"; // PTV mid-grey (#707372) at 0.8

// A small pill showing how long since the vehicle's last report, straddling the marker's bottom-LEFT
// corner (mirrors the vehicle-type pictogram at bottom-right). `data-ts` lets the shared 1s interval
// tick the text without a React re-render. Its background is the only staleness cue: black while live,
// PTV grey once the report is stale (the marker itself keeps its route colour).
function renderLastUpdated(
  markerContent: HTMLElement,
  timestamp: number,
  stale: boolean,
) {
  let el = markerContent.querySelector(
    ".vehicle-updated",
  ) as HTMLDivElement | null;
  if (!timestamp) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("div");
    el.className = "vehicle-updated absolute";
    // Centre on the bottom-left corner (0, height) regardless of text width.
    el.style.left = "0px";
    el.style.top = `${markerBox().height}px`;
    el.style.transform = "translate(-50%, -50%)";
    el.style.padding = "0 3px";
    el.style.borderRadius = "6px";
    el.style.color = "#fff";
    el.style.fontFamily = "var(--font-network-sans)";
    el.style.fontSize = "8px";
    el.style.lineHeight = "12px";
    el.style.whiteSpace = "nowrap";
    el.style.pointerEvents = "none";
    markerContent.appendChild(el);
  }
  el.style.background = stale ? STALE_PILL_BG : LIVE_PILL_BG;
  el.dataset.ts = String(timestamp);
  const text = formatAge(Math.floor(appNow() / 1000) - timestamp);
  if (el.textContent !== text) el.textContent = text;
}

// ─── Cardinal bearing arrow ────────────────────────────────────────────────

const ARROW_ROTATION: Record<Cardinal, number> = {
  North: 0,
  East: 90,
  South: 180,
  West: 270,
};
// Every offset below (pictogram corner, age pill, bearing arrow) is measured from this box, so they all
// follow the badge size for free.
const markerBox = () => iconBox(iconSize());
// Bearing arrow: a right-isosceles triangle whose right angle points in the travel
// direction and whose hypotenuse (the base) sits on the marker edge. A right-
// isosceles triangle's height is half its base, so with a base equal to the marker
// height the apex protrudes marker-height/2 px.
//
// The base also carries a rectangular "overlap tab" reaching ARROW_OVERLAP px back
// INTO the marker. The arrow is the same colour as the marker and painted over it,
// so the tab is invisible — but it makes the arrow physically cover the marker's
// edge, closing the sub-pixel seam that otherwise shows as a hairline gap between
// the two separate (marker + arrow) elements. Widen it to be more forgiving of
// sub-pixel rounding; it can't show, so it only ever helps.
const ARROW_OVERLAP = 2;

// Length of the arrow's base — the side flush against the marker (its vertical
// extent when the arrow points left/right). This is THE knob for how wide the
// junction with the marker is; raise it past the marker height to make the base
// overhang the marker's edges. Because the apex is a right angle, protrusion is
// half the base, so a wider base also makes the arrow stick out further.
const arrowBase = () => markerBox().height;

// Square viewBox arrowBase() across; the element centre is placed on the marker edge
// midpoint (see arrowOffset), so the base — drawn through the SVG centre line —
// lands on the edge, the apex arrowBase()/2 px outside it, and the overlap tab
// ARROW_OVERLAP px inside it. Authored pointing up (N), rotated per cardinal.
const arrowSvg = (color: string) => {
  const s = arrowBase();
  const c = s / 2; // base sits here (the edge); also the right-isosceles height
  // apex → base-left → tab-bottom-left → tab-bottom-right → base-right (→ apex)
  const points = `${c},0 0,${c} 0,${c + ARROW_OVERLAP} ${s},${c + ARROW_OVERLAP} ${s},${c}`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}">` +
    `<polygon points="${points}" fill="${color}" /></svg>`
  );
};

// The marker-edge midpoint for this cardinal, in px from the icon's top-left
// (which sits at the flex wrapper's origin). Each arrow element's centre is placed
// here via explicit top/left; the SVG rotation then swings it to point outward.
function arrowOffset(cardinal: Cardinal): { x: number; y: number } {
  const { width, height } = markerBox();
  switch (cardinal) {
    case Bearing.North:
      return { x: width / 2, y: 0 };
    case Bearing.South:
      return { x: width / 2, y: height };
    case Bearing.East:
      return { x: width, y: height / 2 };
    case Bearing.West:
      return { x: 0, y: height / 2 };
  }
}

/**
 * Where a compass heading points ON SCREEN, once the map's own rotation is taken out.
 *
 * The arrow is a DOM child of the marker, so it lives in the SCREEN frame — but `heading` is a true
 * compass bearing. The two agree only while the map is north-up. Rotate the map and every arrow was
 * off by exactly the rotation: turn the map 90° and a tram heading north pointed east. The route lines
 * underneath turn with the map (they are map-space geometry), so the arrow visibly disagreed with the
 * line its own vehicle was travelling along.
 */
const screenAngle = (heading: number, mapBearing: number) =>
  (((heading - mapBearing) % 360) + 360) % 360;

/** Put the arrow on the edge the travel direction points at, and spin it to match. Split out of
 *  renderBearingArrow so a map rotation can re-place an EXISTING arrow without React re-rendering the
 *  marker — see reorientBearingArrows. */
function placeBearingArrow(div: HTMLDivElement, screenHeading: number) {
  const h = arrowBase();
  const cardinal = toCardinal(screenHeading);
  const { x, y } = arrowOffset(cardinal);
  // Place the square element's centre exactly on the edge midpoint (top/left is its
  // top-left corner, hence the -h/2). No percentage transforms, so the wrapper's own
  // height/width can't shift the arrow.
  div.style.left = `${x - h / 2}px`;
  div.style.top = `${y - h / 2}px`;
  const svg = div.querySelector("svg");
  if (svg) svg.style.transform = `rotate(${ARROW_ROTATION[cardinal]}deg)`;
}

/** Re-place EVERY mounted arrow for a new map rotation, each from the heading stashed on its own
 *  element.
 *
 *  Driven off the DOM rather than the markers ref. That ref is a registration — a marker is in it only
 *  once its own effect has run and filed it — and walking it missed markers that are plainly on screen:
 *  measured, the selection's reported-fix arrow turned with the map while the PREDICTION's stayed where
 *  the previous rotation had left it, so the one the camera is pointed by was the one pointing wrong.
 *  The arrows are the thing being moved, so they are what this asks for. */
export function reorientBearingArrows(mapBearing: number) {
  for (const div of document.querySelectorAll<HTMLDivElement>(
    ".vehicle-bearing",
  )) {
    const heading = div.dataset.heading;
    if (heading == null) continue;
    placeBearingArrow(div, screenAngle(Number(heading), mapBearing));
  }
}

function renderBearingArrow(
  markerContent: HTMLElement,
  heading: number | null,
  color: string,
  mapBearing: number,
) {
  let div = markerContent.querySelector(
    ".vehicle-bearing",
  ) as HTMLDivElement | null;
  if (heading === null) {
    div?.remove();
    return;
  }
  const h = arrowBase(); // element is a square arrowBase() across
  // The arrow is a sibling of the icon (a child of markerContent) appended after it,
  // so it paints over the icon — its inward overlap tab can therefore hide the seam.
  if (!div) {
    div = document.createElement("div");
    div.className = "vehicle-bearing";
    div.style.width = `${h}px`;
    div.style.height = `${h}px`;
    div.innerHTML = arrowSvg(color);
    markerContent.appendChild(div);
  }

  // The COMPASS heading, kept on the element so a rotation can re-derive the screen angle without this
  // component re-rendering — see reorientBearingArrows.
  div.dataset.heading = String(heading);
  placeBearingArrow(div, screenAngle(heading, mapBearing));
  const shape = div.querySelector("svg")?.firstElementChild;
  if (shape) shape.setAttribute("fill", color);
}
