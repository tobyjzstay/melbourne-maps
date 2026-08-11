import { Direction, RouteType, WheelchairBoarding } from "@/types/gtfs";
import {
  Accessibility,
  Bug,
  Calendar1,
  CalendarRange,
  Clock1,
  ExternalLink,
  Focus,
  Hash,
  IdCard,
  Milestone,
  Repeat,
  Shapes,
  ThermometerSnowflake,
  TrainFront,
  Umbrella,
} from "lucide-react";
import React from "react";
import { Heading } from "../components/Heading";
import { IconButton } from "../components/IconButton";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { COLORS, FIT_PADDING, MAP } from "../constants";
import { getFleet } from "../lib/fleet";
import { shapeBounds } from "../lib/geo";
import { MODES } from "../lib/modes";
import { formatStopName, isRailReplacementStop } from "../lib/stop-name";
import { variantSuffix } from "../lib/variants";
import { MapContext, Selected } from "../maps";
import { RouteIcon } from "../route-icon";
import { StopIcon } from "../stop-icon";
import { Connections } from "./Connections";
import { DeparturesBoard } from "./DeparturesBoard";
import {
  directionLabels,
  formatDays,
  parseDateTime,
  routeBase,
} from "./format";
import {
  useRunPattern,
  useStopInfo,
  useTramTrackerRun,
  useTramTrackerStopNos,
  useTripStopDelays,
} from "./hooks";
import { LastUpdated } from "./LastUpdated";
import { SourceBadge } from "./SourceBadge";
import { StopTimeline } from "./StopTimeline";
import { LatLng } from "./types";
import { useSelectDeparture } from "./useSelectDeparture";
import { useTimelineStops } from "./useTimelineStops";

// Stable empty overlay so suppressing TramTracker predictions doesn't churn the timeline memo.
const EMPTY_TT_BY_STOP: Map<string, string> = new Map();

export function Information({ selected }: { selected: Selected }) {
  const {
    map,
    routeMap,
    stopMap,
    shapesMap,
    shapeMetaMap,
    tripShapeMap,
    variantKinds,
    mainShapeIds,
    vehicleMap,
    debugMode,
  } = React.useContext(MapContext);
  const { stop, trip, vehicle, departure } = selected;

  const { stop_code, stop_id: _stopId, stop_url } = stop || {};
  const { shape_id: _shapeId, trip_id: _tripId } = trip || {};
  const { trip: _vehicleTrip, vehicle: _vehicle } = vehicle || {};
  // selected.vehicle is a snapshot frozen at click time; its position goes stale as the vehicle moves.
  // Re-read the live entry from vehicleMap (same key the map keys markers by) so Focus recentres on
  // where the vehicle is NOW, and the last-updated badge stays current. Falls back to the snapshot for
  // a dummy departure with no live marker.
  const liveVehicle = vehicle
    ? (vehicleMap.get(_vehicle?.id ?? _vehicleTrip?.tripId ?? "") ?? vehicle)
    : undefined;
  const { position, timestamp } = liveVehicle || {};
  const { startDate, startTime } = _vehicleTrip || {};
  const startDateTime =
    startDate && startTime ? parseDateTime(startDate, startTime) : null;
  const url = stop_url;
  const stopId = _stopId;
  const tripId = _tripId || _vehicleTrip?.tripId;
  // A TramTracker departure with no live marker still carries the physical tram number,
  // which drives the fleet lookup (class/accessibility/image/id) just like a live vehicle id.
  const vehicleId =
    _vehicle?.id ??
    departure?.vehicleRef ??
    (departure?.vehicleNo != null ? String(departure.vehicleNo) : undefined);

  const shapeId = _shapeId || (tripId ? tripShapeMap?.get(tripId) : undefined);
  const vehicleMeta = shapeId ? shapeMetaMap?.get(shapeId) : undefined;

  const routeId =
    trip?.route_id ??
    vehicleMeta?.route_id ??
    _vehicleTrip?.routeId ??
    departure?.routeId;
  const route = routeId ? routeMap?.get(routeId) : null;
  const {
    route_color: _route_color,
    route_long_name,
    route_text_color: _route_text_color,
    route_type,
  } = route || {};
  const routeColor = _route_color ? `#${_route_color}` : COLORS.unknownRoute;
  const routeTextColor = _route_text_color
    ? `#${_route_text_color}`
    : COLORS.white;

  // Departures-board selection (jump to the live vehicle / trip / prediction) + the trip→vehicle map
  // for per-row accessibility. Shared with the station-cluster panel — see useSelectDeparture.
  const { tripVehicleId, onSelectDeparture } = useSelectDeparture();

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
        if (!cur || score > cur.score)
          best.set(m.route_id, { trip: m.trip_id, score });
      }
    const out = new Map<string, string>();
    for (const [rid, v] of best) out.set(rid, v.trip);
    return out;
  }, [shapeMetaMap]);

  // The trip whose static stop_times drive the timeline: an explicit selection, the
  // live trip when it resolves (metro/tram), else the route's representative trip.
  const gtfsTripId =
    tripId ?? (routeId ? routeRepTrip.get(routeId) : undefined);

  const direction_id =
    trip?.direction_id ?? (vehicleMeta?.direction as Direction);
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
  const { pattern, loading: patternLoading } = useRunPattern(
    tripId,
    startDate,
    vehicleId || null,
    routeId,
    startTime,
  );

  // Live per-stop delays for the selected vehicle's trip — fills estimated times the
  // PTV run pattern lacks (trams have none). Only meaningful for a live vehicle.
  const tripStopDelays = useTripStopDelays(vehicle ? tripId : null);

  // TramTracker predictions for a selected tram (by fleet number = vehicle id) —
  // the preferred tram real-time source, keyed by GTFS stop_id. Also carries the
  // running route-variant suffix (e.g. "a" for a short-working "3a" run).
  // TramTracker predictions key off the physical tram (fleet number = vehicleId), so fetch them for
  // any selected tram that has one — a live vehicle OR an untracked "dummy" departure — giving the
  // timeline its estimated per-stop times either way.
  const isTram = route?.route_type === RouteType.Tram;
  const ttRun = useTramTrackerRun(isTram && vehicleId ? vehicleId : null);
  // GetNextPredictedArrivalTimeAtStopsForTramNo follows the physical tram, so once it finishes
  // this run and moves to its next (e.g. the return service), its predictions belong to a
  // different trip and would leak a future arrival onto this trip's shared stops. TramTracker
  // reports the tram's CURRENT route + direction (Up maps 1:1 to GTFS direction_id: false↔0,
  // true↔1), so only overlay while both still match the selected trip. This reads the tram
  // directly, so it holds even when the GTFS-R feed lags on the trip_id. Suppress only on a
  // positive mismatch — missing route/direction data leaves the overlay on.
  const onSelectedTrip =
    ttRun.routeNo === "" ||
    ((route?.route_short_name == null ||
      routeBase(ttRun.routeNo) === routeBase(route.route_short_name)) &&
      (direction_id == null || ttRun.up === (Number(direction_id) === 1)));
  // Per-stop TramTracker estimates for the timeline: the tram's live run when it's currently on this
  // trip, else nothing. (We deliberately don't splice in the board's own boarding-stop estimate: for a
  // dummy the trip is a representative pattern, so that stop can map to the wrong occurrence — e.g. a
  // terminus vs origin on an out-and-back route — and the frozen estimate goes stale, mixing up times.)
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
  const {
    cityDirection,
    easyAccess,
    flagStopNo,
    name: _name,
    shelter,
    ytShelter,
  } = stopInfo || {};
  const stopNumber = flagStopNo || stop_code;

  // Accessibility for the header chip: the selected vehicle's fleet class, else the stop's own
  // accessibility — TramTracker's easyAccess, then GTFS wheelchair_boarding (rail platforms, and
  // trams via the ingest overlay). A stop is only ever set for a bare stop selection.
  const accessible =
    _accessible ??
    easyAccess ??
    stop?.wheelchair_boarding === WheelchairBoarding.Accessible;
  const direction = direction_id != null ? directionLabels[direction_id] : null;

  const title = trip_headsign || formatStopName(_name ?? stop?.stop_name);
  // For a rail platform, append "Platform X" to the subtitle (title stays the station name). Only
  // Metro platforms carry platform_code in the feed; regional platforms (e.g. Southern Cross) don't.
  // Rail-replacement bus stops carry a bogus platform_code ("Replacement bus") — exclude them.
  const platformText =
    stop?.platform_code && !isRailReplacementStop(stop.stop_name)
      ? `Platform ${stop.platform_code}`
      : null;
  const subtitle = [route_long_name ?? cityDirection, platformText]
    .filter(Boolean)
    .join(" · ");
  // Route-variant suffix, in priority order: the running TramTracker variant (from
  // the tram's headboard route number), then the shape-derived variant check.
  const selectedKind = shapeId ? variantKinds.get(shapeId) : undefined;
  const iconSuffix =
    tramTrackerSuffix ||
    departure?.suffix ||
    (shapeId
      ? variantSuffix(
          selectedKind,
          route ? route.route_type : RouteType.Bus,
          mainShapeIds.has(shapeId),
        )
      : "");

  const latLng = React.useMemo(() => {
    if (!stop && !position) return null;

    return {
      lat: stop?.stop_lat ?? position?.latitude ?? 0,
      lng: stop?.stop_lon ?? position?.longitude ?? 0,
    };
  }, [stop, position]);

  const focusPosition = React.useCallback(() => {
    if (!map || !latLng) return;
    const minZoom = stop ? MAP.zoom.focus.stop : MAP.zoom.focus.vehicle;
    // flyTo animates pan + zoom together, so it eases in smoothly even from a far
    // zoom (setZoom + panTo snapped the zoom first, then panned in a quick jump).
    map.flyTo({
      center: [latLng.lng, latLng.lat],
      zoom: Math.max(map.getZoom() ?? 0, minZoom),
    });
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
      map.flyTo({
        center: [lng, lat],
        zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.stop),
      });
    },
    [map],
  );

  // Merged stop timeline (GTFS base + PTV / GTFS-R / TramTracker estimates). A service date anchors
  // the GTFS times to a real day (enabling past/current/next highlighting): a live vehicle supplies
  // its run's date; a departures-board trip supplies the clicked row's date — so selecting a known
  // trip from a stop shows its schedule. A variant/filter selection has neither, so it stays untimed.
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
    serviceDate: departure?.serviceDate ?? startDate ?? null,
  });
  const timelineLoading = patternLoading || gtfsLoading;

  // A station-cluster selection is rendered by StationInformation instead (merged departures board).
  if (selected.station) return null;
  if (!Object.values(selected).some(Boolean)) return null;

  return (
    <Panel className="right-3 top-3 flex max-h-[calc(100vh-1.5rem)] w-80 flex-col overflow-hidden p-2">
      <div
        className="flex shrink-0 flex-col gap-2 p-2 pb-0"
        style={{
          paddingBottom: tripId ? 0 : undefined,
        }}
      >
        <div className="group flex items-center gap-2">
          {route && <RouteIcon route={route} size="lg" suffix={iconSuffix} />}
          {stop && (
            <StopIcon
              feed={MODES.find((m) => stop.modes?.includes(m.feed))?.feed}
              rr={isRailReplacementStop(stop.stop_name)}
              className="size-6 shrink-0"
            />
          )}
          <div className="min-w-0 flex-1">
            <Marquee auto className="block w-full text-md font-semibold">
              {title}
            </Marquee>
            <Marquee className="block w-full text-xs text-ptv-mid-grey">
              {subtitle}
            </Marquee>
          </div>
          {(latLng || (trip && shapeGeom)) && (
            <IconButton
              label="Focus"
              onClick={latLng ? focusPosition : focusShape}
            >
              <Focus className="size-4" />
            </IconButton>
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
            <div
              className="flex items-center gap-1"
              title={"ID" + (ids.includes(",") ? "s" : "")}
            >
              <IdCard className="size-4 shrink-0" />
              {ids}
            </div>
          )}
          {tramTrackerStopNos.length > 0 && (
            <div
              className="flex items-center gap-1"
              title="TramTracker StopNo(s)"
            >
              <IdCard className="size-4" />
              {tramTrackerStopNos.join(", ")}
            </div>
          )}
          {stopNumber && (
            <div className="flex items-center gap-1" title="Number">
              <Hash className="size-4 shrink-0" />
              {stopNumber}
            </div>
          )}
          {units && (
            <div
              className="flex items-center gap-1"
              title={"Unit" + (units.includes(",") ? "s" : "")}
            >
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
          {false && startDateTime && (
            <>
              <div className="flex items-center gap-1" title="Start date">
                <Calendar1 className="size-4" />
                {startDateTime.toLocaleDateString()}
              </div>
              <div className="flex items-center gap-1" title="Start time">
                <Clock1 className="size-4" />
                {startDateTime.toLocaleTimeString(undefined, {
                  hour: "numeric",
                  minute: "numeric",
                })}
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
          {false && (
            <IconButton
              onClick={() => url && window.open(url, "_blank")}
              label="URL"
            >
              <ExternalLink className="size-4" />
            </IconButton>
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
            <img
              src={`/trams/${image}.png`}
              alt={label}
              className="block h-8"
            />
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
              textColor={routeTextColor}
              onFocus={onFocusStop}
            />
          </div>
        )}
        {isStopOnly && stopId && (
          <Connections info={stopInfo} routeMap={routeMap} />
        )}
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
