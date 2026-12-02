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

// A finger gets the large badge (49x27 against 35x19), since the badge is the tap target; a mouse keeps the
// medium one so a dense map stays legible. A function, read at marker-build time, asking isCompact like the
// list rows do.
const iconSize = (): IconSize => (isCompact() ? "md" : "lg");

const MODE_COLORS: Map<string, string> = new Map(
  MODES.map((m) => [m.feed, m.color]),
);
const MODE_IMAGES: Map<string, string | undefined> = new Map(
  MODES.map((m) => [m.feed, m.image]),
);

// Heading: the feed's own bearing where it has one (regional rail, metro and buses; regional rail has only
// this, as its trips don't resolve to a shape), else the server's tangent off the trip shape — computed once
// per snapshot, rather than by every client holding 7.7 MB of geometry.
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
  // A shape belongs to exactly one route, so the route resolved through it is authoritative.
  const viaShape = meta?.routeId;
  // Buses send the route number, not a route_id, so the feed's value is trusted only when it's a known id.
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

// Only markers inside the viewport mount, padded by this fraction so a small pan reveals neighbours before
// the moveend recull.
const VIEWPORT_MARGIN = 0.25;
/** ...and by at least this: a vehicle can move a few hundred metres between polls, and markers should glide
 *  in from the edge rather than appear mid-view. 500 m covers 120 km/h over a 15 s poll. */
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
  // Vehicles placed by an estimate rather than a report, drawn translucent unless observedIds says
  // otherwise.
  approximateIds?: Set<string>;
  /** Vehicle ids whose run the timetable says has finished (see planEnded). */
  endedIds?: Set<string>;
  getVisibility: (id: string) => boolean;
  // Fleet numbers TramTracker reports at a layover; hidden unless selected.
  layoverIds?: Set<string>;
  map: maplibregl.Map | null;
  /** Estimate-drawn markers still resting mainly on the vehicle's own fix (see observedIds in maps.tsx),
   *  drawn solid rather than as ghosts. Translucency is for positions with no observation behind them, and
   *  for a selected vehicle's two markers. */
  observedIds?: Set<string>;
  /** Fleet numbers TramTracker can place right now — see placedTramIds in maps.tsx. A tram that is in
   *  neither this set nor a fresh fix is hidden from the browse view: nothing can say where it is. */
  placedTramIds?: Set<string>;
  /** When the vehicle behind each marker last reported, in seconds — not the estimate's recompute time,
   *  since the gates below ask whether the vehicle has gone quiet. */
  reportedAt?: Map<string, number>;
  routeMap: Map<string, Route> | null;
  // A selected route/variant: only the vehicles on that variant, by pattern (see selectedVariantKey).
  selectedShapeId: string | null;
  // A pinned vehicle: shows THAT marker and nothing else. Null here and in selectedShapeId → normal
  // browse view.
  selectedVehicleId: string | null;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  /** Only for the selected shape's variant key: a selection can name a shape no vehicle is on. */
  shapeDetails: Map<string, ShapeDetail> | null;
  tripShapeMap: Map<string, string> | null;
  /** Vehicles whose trip has no static timetable (see `unschedulable` in app/api/scheduled-positions.ts). */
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
  // Arrows are DOM children drawn in screen space, so a rotation re-places them imperatively from
  // dataset.heading rather than re-rendering ~400 markers a frame. Keyed on `move`, so every way of rotating
  // is covered.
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

  // Ticks the "last updated" badges without React: one interval over the on-screen markers, writing a badge
  // only when its text changes.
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

  // Nothing to draw: skip mounting and the per-vehicle work — unless a vehicle is selected, which is always
  // shown, so selecting one reveals it.
  if (selectedVehicleId == null && (!showVehicles || activeFeeds.size === 0))
    return null;

  // The selected variant's key (merge group, else pattern), so every vehicle on it shows across reissues and
  // merged shapes. A selected vehicle pins no key.
  const selectedVariantKey =
    selectedShapeId != null && shapeDetails
      ? variantKeyOf(selectedShapeId, shapeDetails)
      : null;

  return (
    <>
      {/* headingCache is a deliberate cross-render memo: it saves ~1000 heading resolutions a pan. */}
      {/* eslint-disable-next-line react-hooks/refs */}
      {Array.from(vehicleMap).map(([vehicleId, vehicle]) => {
        if (!map || !routeMap || !tripShapeMap) return null;
        const vehicleMeta = vehicleMetaMap.get(vehicleId);
        const lat = vehicle.position?.latitude;
        const lon = vehicle.position?.longitude;
        // The feed occasionally swaps coordinates, which would crash setLngLat mid-animation and take the
        // map down.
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
        // Cull first: off-screen vehicles skip resolution and never mount — the main lever against pan lag
        // with ~1000 vehicles.
        if (viewport && !inViewport(lon, lat, viewport)) return null;
        // The selected vehicle is always shown. Compared by vehicle, not map key: a selection's last-seen
        // marker (`~feed`/`~tt`) shares its vehicle, and a ghost is known by its trip (as selectedVehicleId
        // in maps.tsx).
        const fleetNumber =
          vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? vehicleId;
        const isSelected =
          selectedVehicleId != null && fleetNumber === selectedVehicleId;
        // Running at all? The rule shared with the status dots (app/lib/live-evidence.ts), so a dot never
        // claims a vehicle this layer won't draw. Browse view only: search and selection still find it.
        // Counted from the vehicle's own last report (see reportedAt).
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
        // Drop vehicles whose journey (start + scheduled duration) ended hideSeconds ago AND that have
        // stopped reporting; a late or still-reporting vehicle keeps rendering.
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
        // The same rule asked of the timetable, for a trip whose shape doesn't resolve and so has no
        // duration (the schedule pass reports finished runs; see planEnded). Still both halves: over AND
        // quiet.
        if (
          !isSelected &&
          endedIds?.has(fleetNumber) &&
          updatedMs != null &&
          now - updatedMs > VEHICLES.staleSeconds * 1000
        )
          return null;
        // A run nothing can date (no static trip — the 18 Sep 2026 Sunbury HCMTs): the fix's age is the only
        // evidence, so it's held to the longer hideSeconds, with no second opinion behind it.
        if (
          !isSelected &&
          unschedulableIds?.has(fleetNumber) &&
          endMs == null &&
          updatedMs != null &&
          now - updatedMs > VEHICLES.hideSeconds * 1000
        )
          return null;
        // Only vehicles attributable to a real GTFS route; unmatched ones are usually mid-resolution and
        // appear a moment later.
        const feedRoute = resolveRoute(vehicle, routeMap, vehicleMeta);
        if (!feedRoute) return null;
        const route = feedRoute;
        // Night Network view: only vehicles on night routes, and drawn night-colour.
        if (nightMode && !NIGHT_ROUTE_IDS.has(route.id)) return null;
        // The class filter draws only the classes asked for, so unclassed vehicles (every bus) go too; a
        // selected vehicle is always drawn.
        if (
          !isSelected &&
          fleetClasses.size > 0 &&
          !fleetClasses.has(fleetClassOf(route.type, fleetNumber) ?? "")
        )
          return null;
        // The trip's shape, else the sweep's match: tripShapeMap only grows from the GTFS-R feed, so a
        // sweep-only tram had no shape and selecting its variant hid it (route 82 is entirely sweep-only).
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
        // A trip that resolved to no shape defaults to the variant suffix (the main shape almost always
        // resolves); one not resolved yet gets none, so startup doesn't flash "<route>a" across the fleet.
        // Matches the info panel and search.
        const tripId = vehicle.trip?.tripId;
        const shapeResolved =
          !!shapeId || (!!tripId && shapelessTripIds.has(tripId));
        // GTFS-R states a trip, not a headboard, so the variant comes from the shape alone.
        const suffix =
          // isMain comes with the vehicle; absent means not known, so the suffix waits.
          (shapeResolved && vehicleMeta?.isMain != null
            ? variantSuffix(vehicleKind, route.type, vehicleMeta.isMain)
            : "");
        const routeFeed = route.feed ?? String(route.type);
        // Hide vehicles whose mode has no visible routes (mode fully unchecked) — but never the
        // selected vehicle, which stays visible even with its mode (or the master toggle) off.
        if (!isSelected && !activeFeeds.has(routeFeed)) return null;
        // Nothing can place this tram: its fix is stale and TramTracker has no sighting either (tram 6025's
        // marker sat on one point for 23 minutes; 25 of 38 trams were like it at 01:05). Trams only, since
        // no other mode has a second source to say "I can't see it". Browse view only.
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
        // A selection draws its markers in the route's own colour, matching the selected line, without the
        // network or night override.
        const isolating = selectedVehicleId != null || selectedShapeId != null;
        const networkColor = isolating
          ? undefined
          : nightMode
            ? COLORS.night
            : // Rail-replacement buses sit in the metro feed but aren't that network: their own colour.
              networkModes.has(routeFeed) && !isReplacementBus(route)
              ? MODE_COLORS.get(routeFeed)
              : undefined;
        // A selected vehicle shows only its own marker; a selected route/variant shows every vehicle on it,
        // by variant key (merge group or pattern), across reissues and merged shapes.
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
  // Subscribed so that crossing the breakpoint re-renders the imperative badge; the size itself still comes
  // from iconSize().
  const compact = useCompact();
  const onClickRef = React.useRef(onClick);
  React.useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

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
    // Stale against the app clock, so a frozen snapshot judges its own positions; read in render, which
    // every vehicle poll re-runs.
    Math.floor(appNow() / 1000) - Number(timestamp ?? 0) >
    VEHICLES.staleSeconds;
  // A stale vehicle keeps its route colour (the grey age badge is the cue): recolouring made every stale
  // marker impersonate route 58, the one genuinely grey route.
  const effectiveColor = networkColor ?? color;
  const effectiveTextColor = networkColor ? COLORS.white : textColor;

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
    // Rebuilding the markup is the only way to resize the badge; it drops the pictogram, pill and arrow,
    // which the render* calls below restore.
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
      // The route can change under a marker that keeps its identity (a tram finishing a 96 and starting an
      // 11 kept reading 96), and colour and suffix rarely change with it, so the route is compared directly.
      // Time travel re-routes much of the fleet at once.
      id !== renderedRouteRef.current ||
      displayChanged
    ) {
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
      // subpixelPositioning: otherwise maplibre rounds to whole pixels on moveend and every marker jumps ~1
      // px.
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

    // Translucent for a position nothing observed (an anchored one reads solid; see observedIds). Set
    // through MapLibre, which owns element.style.opacity and rewrites it every frame, and reapplied each
    // pass since the element is reused.
    markerRef.current.setOpacity(approximate && !observed ? "0.8" : undefined);

    markersMap.current.set(vehicleId, [markerRef.current]);
    // onClick is excluded (the handler reads onClickRef): re-running would redo ~400 marker updates per selection.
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
  // Icon carries an inline mr-1 for text lists; zero here, so the bearing pieces centre on the marker.
  iconEl.style.marginRight = "0";
}

// ─── Vehicle-type pictogram ────────────────────────────────────────────────

const PICTOGRAM_SIZE = 16; // px, square (the roundels have a 1:1 viewBox)

// The mode pictogram, centred on the marker's bottom-right corner.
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
  el.style.left = `${markerBox().width - PICTOGRAM_SIZE / 2}px`;
  el.style.top = `${markerBox().height - PICTOGRAM_SIZE / 2}px`;
}

// ─── Last-updated badge ─────────────────────────────────────────────────────

function formatAge(seconds: number): string {
  const s = Math.max(0, seconds);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m`;
}

const LIVE_PILL_BG = "rgba(0, 0, 0, 0.80)"; // black at 0.8
const STALE_PILL_BG = "rgba(112, 115, 114, 0.80)"; // PTV mid-grey (#707372) at 0.8

// The time since the last report, in a pill centred on the bottom-left corner; `data-ts` lets the shared
// interval tick it. Its background is the only staleness cue: black while live, PTV grey once stale.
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
// Bearing arrow: a right-isosceles triangle, apex in the travel direction and base on the marker edge, so it
// protrudes half its base. A tab reaching ARROW_OVERLAP px back into the marker — same colour, painted over
// it — closes the sub-pixel seam between the two elements.
const ARROW_OVERLAP = 2;

// The base's length, the knob for how wide the junction is; the protrusion is half of it.
const arrowBase = () => markerBox().height;

// Authored pointing north in a square viewBox centred on the edge midpoint (see arrowOffset), then rotated.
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

// The marker-edge midpoint for this cardinal, from the icon's top-left.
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

/** A compass heading on screen, with the map's rotation taken out: the arrow lives in screen space, so on a
 *  rotated map it pointed off by the rotation while its route line turned with the map. */
const screenAngle = (heading: number, mapBearing: number) =>
  (((heading - mapBearing) % 360) + 360) % 360;

/** Split out so a rotation can re-place an existing arrow without a re-render (see
 *  reorientBearingArrows). */
function placeBearingArrow(div: HTMLDivElement, screenHeading: number) {
  const h = arrowBase();
  const cardinal = toCardinal(screenHeading);
  const { x, y } = arrowOffset(cardinal);
  div.style.left = `${x - h / 2}px`;
  div.style.top = `${y - h / 2}px`;
  const svg = div.querySelector("svg");
  if (svg) svg.style.transform = `rotate(${ARROW_ROTATION[cardinal]}deg)`;
}

/** Re-places every mounted arrow from the heading on its own element — read from the DOM, not the markers
 *  ref, which missed markers whose effect hadn't run yet (the prediction's arrow stayed put while the fix's
 *  turned). */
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
  // Appended after the icon, so it paints over it and the tab hides the seam.
  if (!div) {
    div = document.createElement("div");
    div.className = "vehicle-bearing";
    div.style.width = `${h}px`;
    div.style.height = `${h}px`;
    div.innerHTML = arrowSvg(color);
    markerContent.appendChild(div);
  }

  // The compass heading, so a rotation can re-derive the screen angle (see reorientBearingArrows).
  div.dataset.heading = String(heading);
  placeBearingArrow(div, screenAngle(heading, mapBearing));
  const shape = div.querySelector("svg")?.firstElementChild;
  if (shape) shape.setAttribute("fill", color);
}
