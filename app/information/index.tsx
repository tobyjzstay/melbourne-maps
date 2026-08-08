import { StopDeparture } from "@/types/departures";
import { Direction, RouteType, Trip, WheelchairBoarding } from "@/types/gtfs";
import {
  Accessibility,
  Bug,
  Calendar1,
  CalendarRange,
  Clock1,
  Focus,
  Hash,
  IdCard,
  Milestone,
  Repeat,
  Shapes,
  ThermometerSnowflake,
  TrainFront,
  Umbrella
} from "lucide-react";
import React from "react";
import { Heading } from "../components/Heading";
import { Panel } from "../components/Panel";
import { useIsOverflowing } from "../components/util";
import { COLORS, FIT_PADDING, MAP } from "../constants";
import { getFleet } from "../lib/fleet";
import { variantSuffix } from "../lib/variants";
import { MapContext, Selected, SelectedContext } from "../maps";
import { Icon } from "../route-icon";
import { shapeBounds } from "../util";
import { Connections } from "./Connections";
import { DeparturesBoard } from "./DeparturesBoard";
import { directionLabels, formatDays, parseDateTime, routeBase } from "./format";
import { useRunPattern, useStopInfo, useTramTrackerRun, useTramTrackerStopNos, useTripStopDelays } from "./hooks";
import { LastUpdated } from "./LastUpdated";
import { SourceBadge } from "./SourceBadge";
import { StopTimeline } from "./StopTimeline";
import { LatLng } from "./types";
import { useTimelineStops } from "./useTimelineStops";

// Stable empty overlay so suppressing TramTracker predictions doesn't churn the timeline memo.
const EMPTY_TT_BY_STOP: Map<string, string> = new Map();

export function Information({ selected }: { selected: Selected }) {
  const { map, routeMap, stopMap, shapesMap, shapeMetaMap, tripShapeMap, variantKinds, mainShapeIds, vehicleMap, debugMode } =
    React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);
  const { stop, trip, vehicle, departure } = selected;

  const { stop_id: _stopId } = stop || {};
  const { shape_id: _shapeId, trip_id: _tripId } = trip || {};
  const { position, timestamp, trip: _vehicleTrip, vehicle: _vehicle } = vehicle || {};
  const { startDate, startTime } = _vehicleTrip || {};
  const startDateTime = startDate && startTime ? parseDateTime(startDate, startTime) : null;

  const stopId = _stopId;
  const tripId = _tripId || _vehicleTrip?.tripId;
  // A TramTracker departure with no live marker still carries the physical tram number,
  // which drives the fleet lookup (class/accessibility/image/id) just like a live vehicle id.
  const vehicleId =
    _vehicle?.id ?? departure?.vehicleRef ?? (departure?.vehicleNo != null ? String(departure.vehicleNo) : undefined);

  const shapeId = _shapeId || (tripId ? tripShapeMap?.get(tripId) : undefined);
  const vehicleMeta = shapeId ? shapeMetaMap?.get(shapeId) : undefined;

  const routeId = trip?.route_id ?? vehicleMeta?.route_id ?? _vehicleTrip?.routeId ?? departure?.routeId;
  const route = routeId ? routeMap?.get(routeId) : null;
  const { route_color: _route_color, route_long_name, route_type } = route || {};
  const routeColor = _route_color ? `#${_route_color}` : COLORS.unknownRoute;

  // Live vehicles indexed by the trip they're running, so a departures-board row
  // can jump to the vehicle serving that trip (like clicking a stop on a run).
  const vehicleByTrip = React.useMemo(() => {
    const m = new Map<string, NonNullable<Selected["vehicle"]>>();
    vehicleMap?.forEach((v) => {
      const tid = v.trip?.tripId;
      if (tid) m.set(tid, v);
    });
    return m;
  }, [vehicleMap]);

  // trip_id → live vehicle id, so a departures/arrivals row can derive its vehicle's
  // accessibility from the same vehicle a click would open (arrivals often match only by trip).
  const tripVehicleId = React.useMemo(() => {
    const m = new Map<string, string>();
    vehicleByTrip.forEach((v, tid) => {
      if (v.vehicle?.id) m.set(tid, v.vehicle.id);
    });
    return m;
  }, [vehicleByTrip]);

  // Click a departure: if a live vehicle is running it, jump to that vehicle;
  // otherwise select the trip so its stopping pattern (static schedule) shows.
  const onSelectDeparture = React.useCallback(
    (d: StopDeparture) => {
      // Rows carry the physical vehicle id (vehicleMap is keyed by GTFS-RT vehicle id) —
      // jump straight to that live vehicle when it's on the map. vehicleRef works for any
      // mode (tram number or train car-set id); fall back to the numeric tram number.
      const vehicleKey = d.vehicleRef ?? (d.vehicleNo != null ? String(d.vehicleNo) : null);
      if (vehicleKey) {
        const byNo = vehicleMap?.get(vehicleKey);
        if (byNo) {
          setSelected({ vehicle: byNo });
          return;
        }
      }
      const v = vehicleByTrip.get(d.tripId);
      if (v) {
        setSelected({ vehicle: v });
        return;
      }
      // No live vehicle and no GTFS trip (a TramTracker row for an untracked tram).
      // Rather than do nothing, open a card built from the prediction itself — route,
      // destination, and fleet info resolved from the physical vehicle id.
      if (!d.tripId) {
        if (vehicleKey) setSelected({ departure: d });
        return;
      }
      const selectedTrip: Trip = {
        trip_id: d.tripId,
        route_id: d.routeId as Trip["route_id"],
        shape_id: tripShapeMap?.get(d.tripId),
        trip_headsign: d.destination,
        direction_id: (d.directionId ?? undefined) as Direction | undefined,
        service_id: "",
      };
      setSelected({ trip: selectedTrip });
    },
    [vehicleByTrip, vehicleMap, setSelected, tripShapeMap],
  );

  // route_id → a representative static trip (the most-served "main" pattern). V/Line
  // (regional) live trip_ids reference a service period absent from the static feed,
  // so getStopTimesForTrip on the live id returns nothing; fall back to this so the
  // stop timeline still populates from the route's stopping pattern.
  const routeRepTrip = React.useMemo(() => {
    const best = new Map<string, { trip: string; score: number }>();
    if (shapeMetaMap)
      for (const m of shapeMetaMap.values()) {
        if (!m.route_id || !m.trip_id) continue;
        const score = (m.kind === "main" ? 1e6 : 0) + (m.trips ?? 0);
        const cur = best.get(m.route_id);
        if (!cur || score > cur.score) best.set(m.route_id, { trip: m.trip_id, score });
      }
    const out = new Map<string, string>();
    for (const [rid, v] of best) out.set(rid, v.trip);
    return out;
  }, [shapeMetaMap]);

  // The trip whose static stop_times drive the timeline: an explicit selection, the
  // live trip when it resolves (metro/tram), else the route's representative trip.
  const gtfsTripId = tripId ?? (routeId ? routeRepTrip.get(routeId) : undefined);

  const direction_id = trip?.direction_id ?? (vehicleMeta?.direction as Direction);
  // Variant rollups (shared by every shape of the pattern): trip count + the days
  // it runs. Resolved from the selected shape's meta for both trip and vehicle
  // selections.
  const selectedMeta = shapeId ? shapeMetaMap?.get(shapeId) : undefined;
  const variantTrips = !vehicle && selectedMeta?.trips;
  const variantDays = formatDays(selectedMeta?.days ?? 0);

  const {
    accessible: _accessible,
    airConditioned,
    image,
    label: _label,
    name,
    ids: _ids,
  } = (vehicleId && getFleet(route_type, vehicleId)) || {};
  const label = _label || vehicle?.vehicle?.label || "";
  const labelName = name && label ? `${name} (${label})` : label;
  const ids =
    _ids?.map((id) => id.id).join(", ") ||
    vehicle?.vehicle?.id ||
    departure?.vehicleRef ||
    (departure?.vehicleNo != null ? String(departure.vehicleNo) : undefined);
  const units = _ids?.map((id) => id.unit).join(", ");

  // Live run pattern (needs trip_id + service date). Resolved before the header so a
  // V/Line run's destination can supply the headsign when the live trip isn't static.
  const { pattern, loading: patternLoading } = useRunPattern(tripId, startDate, vehicleId || null, routeId, startTime);

  // Live per-stop delays for the selected vehicle's trip — fills estimated times the
  // PTV run pattern lacks (trams have none). Only meaningful for a live vehicle.
  const tripStopDelays = useTripStopDelays(vehicle ? tripId : null);

  // TramTracker predictions for a selected tram (by fleet number = vehicle id) —
  // the preferred tram real-time source, keyed by GTFS stop_id. Also carries the
  // running route-variant suffix (e.g. "a" for a short-working "3a" run).
  const isTram = route?.route_type === RouteType.Tram;
  const ttRun = useTramTrackerRun(isTram && vehicle ? vehicleId : null);
  // GetNextPredictedArrivalTimeAtStopsForTramNo follows the physical tram, so once it finishes
  // this run and moves to its next (e.g. the return service), its predictions belong to a
  // different trip and would leak a future arrival onto this trip's shared stops. TramTracker
  // reports the tram's CURRENT route + direction (Up maps 1:1 to GTFS direction_id: false↔0,
  // true↔1), so only overlay while both still match the selected trip. This reads the tram
  // directly, so it holds even when the GTFS-R feed lags on the trip_id. Suppress only on a
  // positive mismatch — missing route/direction data leaves the overlay on.
  const onSelectedTrip =
    ttRun.routeNo === "" ||
    ((route?.route_short_name == null || routeBase(ttRun.routeNo) === routeBase(route.route_short_name)) &&
      (direction_id == null || ttRun.up === (Number(direction_id) === 1)));
  const tramTrackerByStop = onSelectedTrip ? ttRun.byStop : EMPTY_TT_BY_STOP;
  const tramTrackerSuffix = onSelectedTrip ? ttRun.suffix : "";

  // TramTracker StopNo for the selected stop — debug-only.
  const tramTrackerStopNos = useTramTrackerStopNos(stopId);

  // Header: destination (headsign) + route name. Regional live trips carry no static
  // headsign, so fall back to the resolved PTV run's destination.
  const trip_headsign =
    trip?.trip_headsign ??
    vehicleMeta?.headsign ??
    pattern?.destination?.replace(/\s+Railway Station$/i, "") ??
    departure?.destination;
  const isStopOnly = !!stop && !trip && !vehicle;
  // TramTracker detail for a bare stop selection — its attribute chips render in the
  // metadata row below, and its connections feed the Connections block.
  const stopInfo = useStopInfo(stopId);
  const { cityDirection, easyAccess, flagStopNo, name: _name, shelter, ytShelter } = stopInfo || {};

  // Accessibility for the header chip: the selected vehicle's fleet class, else the stop's own
  // accessibility — TramTracker's easyAccess, then GTFS wheelchair_boarding (rail platforms, and
  // trams via the ingest overlay). A stop is only ever set for a bare stop selection.
  const accessible = _accessible ?? easyAccess ?? stop?.wheelchair_boarding === WheelchairBoarding.Accessible;
  const direction = direction_id != null ? directionLabels[direction_id] : null;

  const headerTitle = trip_headsign || (_name ?? stop?.stop_name);
  const headerSubtitle = route_long_name ?? cityDirection;
  // Route-variant suffix, in priority order: the running TramTracker variant (from
  // the tram's headboard route number), then the shape-derived variant check.
  const selectedKind = shapeId ? variantKinds.get(shapeId) : undefined;
  const iconSuffix =
    tramTrackerSuffix ||
    departure?.suffix ||
    (shapeId ? variantSuffix(selectedKind, route ? route.route_type : RouteType.Bus, mainShapeIds.has(shapeId)) : "");

  const latLng = React.useMemo(() => {
    if (!stop && !position) return null;

    return {
      lat: stop?.stop_lat ?? position?.latitude ?? 0,
      lng: stop?.stop_lon ?? position?.longitude ?? 0,
    };
  }, [stop, position]);

  const { ref, overflowing, animationKey } = useIsOverflowing<HTMLSpanElement>([vehicleId]);
  // Its own overflow state (reset when the headsign changes) so the destination
  // marquee-scrolls independently of the route long name below it.
  const {
    ref: headsignRef,
    overflowing: headsignOverflowing,
    animationKey: headsignKey,
  } = useIsOverflowing<HTMLSpanElement>([headerTitle]);

  const focusPosition = React.useCallback(() => {
    if (!map || !latLng) return;
    const minZoom = stop ? MAP.zoom.stop : MAP.zoom.vehicle;
    // flyTo animates pan + zoom together, so it eases in smoothly even from a far
    // zoom (setZoom + panTo snapped the zoom first, then panned in a quick jump).
    map.flyTo({ center: [latLng.lng, latLng.lat], zoom: Math.max(map.getZoom() ?? 0, minZoom) });
  }, [map, latLng, stop]);

  // Fit the whole route shape into view — same result as clicking its line on the map.
  const shapeGeom = shapeId ? shapesMap?.get(shapeId) : undefined;
  const focusShape = React.useCallback(() => {
    if (!map || !shapeGeom) return;
    const bounds = shapeBounds(shapeGeom);
    if (bounds) map.fitBounds(bounds, { padding: FIT_PADDING });
  }, [map, shapeGeom]);

  const onFocusStop = React.useCallback(
    ({ lat, lng }: LatLng) => {
      if (!map) return;
      map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.stop) });
    },
    [map],
  );

  // Merged stop timeline (GTFS base + PTV / GTFS-R / TramTracker estimates). Only live
  // vehicles supply a service date; variant/filter selections have none, so no highlighting.
  const {
    timelineStops,
    hasTimes,
    loading: gtfsLoading,
  } = useTimelineStops({
    gtfsTripId,
    pattern,
    tripStopDelays,
    tramTrackerByStop,
    stopMap,
    serviceDate: startDate ?? null,
  });
  const timelineLoading = patternLoading || gtfsLoading;

  if (!Object.values(selected).some(Boolean)) return null;

  return (
    <Panel className="right-3 top-3 flex max-h-[calc(100vh-1.5rem)] w-80 flex-col overflow-hidden p-2">
      <div
        className="flex shrink-0 flex-col gap-2 p-2 pb-0"
        style={{
          paddingBottom: tripId ? 0 : undefined,
        }}
      >
        <div className="flex items-center gap-2">
          {route && <Icon route={route} size="lg" suffix={iconSuffix} />}
          <div className="min-w-0 flex-1">
            <span
              ref={headsignRef}
              className="relative block w-full overflow-hidden whitespace-nowrap text-ellipsis text-md font-semibold"
            >
              <span key={headsignKey} className={`marquee${headsignOverflowing ? " animate-auto" : ""}`}>
                {headerTitle}
              </span>
            </span>
            <span
              ref={ref}
              className="relative block w-full overflow-hidden whitespace-nowrap text-ellipsis text-xs text-ptv-light-warm-grey"
            >
              <span key={animationKey} className={`marquee${overflowing ? " animate-auto" : ""}`}>
                {headerSubtitle}
              </span>
            </span>
          </div>
          {(latLng || (trip && shapeGeom)) && (
            <button className="hover:bg-hover rounded p-1" title="Focus" onClick={latLng ? focusPosition : focusShape}>
              <Focus className="size-4" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs flex-wrap">
          {direction && (
            <div className="flex items-center gap-1" title="Direction">
              <Milestone className="size-4" />
              {direction}
            </div>
          )}
          {!!variantTrips && variantTrips > 0 && (
            <div className="flex items-center gap-1" title="Weekly trips">
              <Repeat className="size-4 shrink-0" />
              {variantTrips}
            </div>
          )}
          {variantDays && (
            <div className="flex items-center gap-1" title="Trip days">
              <CalendarRange className="size-4 shrink-0" />
              {variantDays}
            </div>
          )}
          {ids && (
            <div className="flex items-center gap-1" title={"ID" + (ids.includes(",") ? "s" : "")}>
              <IdCard className="size-4 shrink-0" />
              {ids}
            </div>
          )}
          {tramTrackerStopNos.length > 0 && (
            <div className="flex items-center gap-1" title="TramTracker StopNo(s)">
              <IdCard className="size-4" />
              {tramTrackerStopNos.join(", ")}
            </div>
          )}
          {flagStopNo && (
            <div className="flex items-center gap-1" title="Number">
              <Hash className="size-4 shrink-0" />
              {flagStopNo}
            </div>
          )}
          {units && (
            <div className="flex items-center gap-1" title={"Unit" + (units.includes(",") ? "s" : "")}>
              <TrainFront className="size-4 shrink-0" />
              {units}
            </div>
          )}
          {labelName && (
            <div className="flex items-center gap-1" title="Class">
              <Shapes className="size-4" />
              {labelName}
            </div>
          )}
          {accessible && (
            <span title="Accessible">
              <Accessibility className="size-4" />
            </span>
          )}
          {airConditioned && (
            <span title="Air Conditioned">
              <ThermometerSnowflake className="size-4" />
            </span>
          )}
          {startDateTime && (
            <>
              <div className="flex items-center gap-1" title="Start date">
                <Calendar1 className="size-4" />
                {startDateTime.toLocaleDateString()}
              </div>
              <div className="flex items-center gap-1" title="Start time">
                <Clock1 className="size-4" />
                {startDateTime.toLocaleTimeString(undefined, { hour: "numeric", minute: "numeric" })}
              </div>
            </>
          )}
          {timestamp && (
            <span title="Last updated">
              <LastUpdated timestamp={timestamp} />
            </span>
          )}

          {(shelter || ytShelter) && (
            <span title="Shelter">
              <Umbrella className="size-4" />
            </span>
          )}

          {process.env.NODE_ENV === "development" && debugMode && (
            <>
              {routeId && (
                <div className="flex items-center gap-1" title="Route ID">
                  <Bug className="size-4" />
                  {routeId}
                </div>
              )}
              {shapeId && (
                <div className="flex items-center gap-1" title="Shape ID">
                  <Bug className="size-4" />
                  {shapeId}
                </div>
              )}
              {stopId && (
                <div className="flex items-center gap-1" title="Stop ID">
                  <Bug className="size-4" />
                  {stopId}
                </div>
              )}
              {tripId && (
                <div className="flex items-center gap-1" title="Trip ID">
                  <Bug className="size-4" />
                  {tripId}
                </div>
              )}
              {vehicleId && (
                <div className="flex items-center gap-1" title="Vehicle ID">
                  <Bug className="size-4" />
                  {vehicleId}
                </div>
              )}
            </>
          )}
        </div>
        {image && (
          <div className="flex w-fit items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/trams/${image}.png`} alt={label} className="block h-8" />
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-2 pb-0">
        {tripId && timelineStops.length > 0 && (
          <div className="flex min-h-0 flex-1 flex-col gap-1">
            <Heading>
              <div className="flex w-full items-center justify-between gap-1">
                <span>Stops</span>
                {hasTimes && <SourceBadge rows={timelineStops} />}
              </div>
            </Heading>
            <StopTimeline
              stops={timelineStops}
              hasTimes={hasTimes}
              loading={timelineLoading}
              focusKey={tripId}
              color={routeColor}
              onFocus={onFocusStop}
            />
          </div>
        )}
        {isStopOnly && stopId && <Connections info={stopInfo} routeMap={routeMap} />}
        {isStopOnly && stopId && (
          <DeparturesBoard
            stopId={stopId}
            routeMap={routeMap}
            variantKinds={variantKinds}
            mainShapeIds={mainShapeIds}
            tripVehicleId={tripVehicleId}
            onSelectDeparture={onSelectDeparture}
          />
        )}
      </div>
    </Panel>
  );
}
