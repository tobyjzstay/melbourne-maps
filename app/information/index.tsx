import { ShapeKind } from "@/types/shape";
import type { Route } from "@/types/route";
import { StopDeparture } from "@/types/departures";
import { Feed } from "@/types/feed";
import { Direction, RouteType, Trip, WheelchairBoarding } from "@/types/gtfs";
import {
  Accessibility,
  Bug,
  Calendar1,
  CalendarCheck,
  CalendarRange,
  CalendarX,
  Clock1,
  Focus,
  Hash,
  IdCard,
  Loader2,
  Milestone,
  Repeat,
  Shapes,
  ThermometerSnowflake,
  TrainFront,
  Umbrella,
  X,
} from "lucide-react";
import React from "react";
import { Chip } from "../components/Chip";
import { Alert } from "../components/Hatch";
import { Heading } from "../components/Heading";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { RouteIcon } from "../components/RouteIcon";
import { Separator } from "../components/Separator";
import { StopIcon } from "../components/StopIcon";
import { Summary } from "../components/Summary";
import { Tabs } from "../components/Tabs";
import { COLORS } from "../constants";
import { getName } from "../filters/format";
import { useSelectionDisruptions } from "../hooks/useDisruptions";
import { focusZoom, getFitOffset, getFitPadding } from "../hooks/useLayoutMode";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { cn } from "../lib/cn";
import { countActiveDisruptions } from "../lib/disruptions";
import { getFleet } from "../lib/fleet";
import { shapeBounds } from "../lib/geo";
import { useLiveTrams } from "../lib/live-trams";
import { getRouteCode } from "../lib/routes";
import { primaryFeed } from "../lib/modes";
import {
  busStopNumber,
  formatStopName,
  isRailReplacementStop,
  TT_STOP_PREFIX,
} from "../lib/stop-name";
import { setTramPattern } from "../lib/tram-pattern";
import { findTramRun, headboardNamesNextRun } from "../lib/tram-run";
import { TRAM_STOP_MAP } from "../lib/tram-stops";
import {
  drawnShapeIds,
  fansOutToVariant,
  mergeGroupShapeIds,
  isMainShape,
  variantSuffix,
} from "../lib/variants";
import {
  ApproximateVehiclesContext,
  LiveShapesContext,
  MapContext,
  Selected,
  SelectedContext,
  TrackerShapesContext,
} from "../map/maps";
import { SheetContext } from "../SheetContext";
import {
  connectionRoutes,
  Connections,
  connectionStations,
} from "./Connections";
import { DeparturesBoard } from "./DeparturesBoard";
import { Disruptions } from "./Disruptions";
import {
  directionLabels,
  formatDays,
  melbTodayStr,
  parseDateTime,
  routeBase,
  servicePeriodStatus,
} from "./format";
import {
  useRunPattern,
  useShapeTrips,
  useStopDetail,
  useStopInfo,
  useTramTrackerRun,
  useTramTrackerStopNos,
  useTripOrigin,
  useTripStopDelays,
  useVehicleServices,
} from "./hooks";
import { LastUpdated } from "./LastUpdated";
import { ServicesBoard } from "./ServicesBoard";
import { StopTimeline } from "./StopTimeline";
import { LatLng } from "./types";
import { useResizableSecondary } from "./useResizableSecondary";
import { useTimelineStops } from "./useTimelineStops";
import { ghostKey } from "../hooks/useVehicles";

// Stable empty overlay so suppressing TramTracker predictions doesn't churn the timeline memo.
const EMPTY_TT_STOPS: { estimated: string; stopId: string }[] = [];
const EMPTY_TT_BY_STOP: Map<string, string> = new Map();

// Debug chips print a merged variant's ids as "<common prefix>: <tail>, <tail>", the prefix trimmed back to a
// delimiter so no token is split.
const ID_DELIM = /[-._:]/;
function joinIds(ids: string[]): string {
  if (ids.length <= 1) return ids.join(", ");
  let end = 0;
  outer: for (; end < ids[0].length; end++) {
    const c = ids[0][end];
    for (const id of ids) if (id[end] !== c) break outer;
  }
  let cut = 0; // last delimiter boundary within the common prefix
  for (let i = 0; i < end; i++) if (ID_DELIM.test(ids[0][i])) cut = i + 1;
  if (cut < 3) return ids.join(", ");
  return `${ids[0].slice(0, cut)}: ${ids.map((id) => id.slice(cut)).join(", ")}`;
}

// The header's Focus control: a live vehicle toggles follow mode (a user pan or list-scroll turns it off), a
// stop pans to it, and a trip or route fits its shape. It reads follow state itself, so only it re-renders on
// toggle.
function FocusButton({
  isVehicle,
  hasPosition,
  focusPosition,
  focusShape,
}: {
  focusPosition: () => void;
  focusShape: () => void;
  hasPosition: boolean;
  isVehicle: boolean;
}) {
  const { autoFocus, setAutoFocus, refocus } = React.useContext(SelectedContext);
  const onClick = () => {
    if (isVehicle) {
      // Follow only: tilting belongs to the compass button, and two controls for one camera property undid each
      // other.
      if (autoFocus) setAutoFocus(false);
      else {
        setAutoFocus(true);
        refocus(); // turning follow back on re-scrolls the timeline too
      }
    } else if (hasPosition) {
      focusPosition();
    } else {
      focusShape();
    }
  };
  return (
    <IconButton
      active={isVehicle ? autoFocus : undefined}
      label={
        isVehicle
          ? autoFocus
            ? "Stop following"
            : "Follow vehicle"
          : "Focus"
      }
      onClick={onClick}
    >
      <Icon icon={Focus} />
    </IconButton>
  );
}

// Memoised on `selected` alone, so a vehicle poll never re-renders the panel body; live-data consumers read
// VehicleContext themselves (see app/map/maps.tsx).
export const Information = React.memo(function Information({
  selected,
  bare = false,
  fill = false,
}: {
  // Strips the floating card for the responsive shell (see Filters).
  bare?: boolean;
  // Stretch to the slot's height (the tablet side panel); the desktop cards size to their content.
  fill?: boolean;
  selected: Selected;
}) {
  const {
    map,
    routeMap,
    shapeDetails,
    stopMap,
    shapesMap,
    tripShapeMap,
    mainShapeIds,
    shapelessTripIds,
    vehicleMetaMap,
  } = React.useContext(MapContext);
  const { debugMode } = React.useContext(MapSettingsContext);
  // Shapes with a live vehicle now, reference-stable across position-only polls: whether an unscheduled
  // variant still has a live service to show.
  const liveShapeIds = React.useContext(LiveShapesContext);
  /** The same, for trams only TramTracker can see — layovers already excluded. See trackerShapeIds. */
  const trackerShapeIds = React.useContext(TrackerShapesContext);
  // Sweep-placed fleet numbers, for the debug trip-provenance rows.
  const approximateIds = React.useContext(ApproximateVehiclesContext);
  const { setSelected, setAutoFocus, refocus } =
    React.useContext(SelectedContext);
  // Subscribe only, read for `laterRuns` below; `sweptTram` asks for this tram's detail, and both read one store.
  const sweptShapes = useLiveTrams(false);
  const { stop, trip, vehicle, departure } = selected;

  const { id: _stopId } = stop ?? {};
  const { shape_id: _shapeId, trip_id: _tripId } = trip ?? {};
  const { trip: _vehicleTrip, vehicle: _vehicle } = vehicle ?? {};
  const { startDate, startTime } = _vehicleTrip ?? {};
  const startDateTime =
    startDate && startTime ? parseDateTime(startDate, startTime) : null;
  const stopId = _stopId;
  // The TramTracker StopNo behind the selection: a debug-overlay stop (no `stop` at all), or a TramTracker-only
  // stop (`tt:1297`), whose services must be asked for by StopNo.
  const ttStopNo =
    selected.ttStop?.stopNo ??
    (stopId?.startsWith(TT_STOP_PREFIX)
      ? Number(stopId.slice(TT_STOP_PREFIX.length))
      : undefined);
  // The vehicle's trip_id is already corrected in the merged feed (see rematchTripIds).
  const tripId = _tripId || _vehicleTrip?.tripId;
  // A TramTracker departure with no marker still names its tram, which drives the fleet lookup.
  const vehicleId =
    _vehicle?.id ??
    departure?.vehicleRef ??
    (departure?.vehicleNo != null ? String(departure.vehicleNo) : undefined);

  const sweptShapeId = null;
  const shapeId =
    _shapeId ||
    sweptShapeId ||
    (tripId ? tripShapeMap?.get(tripId) : undefined);
  const vehicleMeta = shapeId ? shapeDetails?.get(shapeId) : undefined;

  const routeId =
    trip?.route_id ??
    vehicleMeta?.routeId ??
    _vehicleTrip?.routeId ??
    departure?.routeId;
  const route = routeId ? routeMap?.get(routeId) : null;
  // Disruptions naming the selected route and/or stop — with its parent station, since rail alerts name
  // stations — fetched when the panel opens rather than polled for the whole network (211 KB).
  const panelDisruptions = useSelectionDisruptions(routeId, [
    stopId,
    stop?.parentStation,
  ]);
  // Nothing in effect yet: the hatch greys out, and isn't drawn at all on the merged layouts.
  const disruptionsUpcoming =
    panelDisruptions.length > 0 &&
    countActiveDisruptions(panelDisruptions) === 0;
  // At most one alert open at a time. Reset during render when the selection changes: the panel stays mounted,
  // and an effect would leave a one-paint flash.
  const [openAlerts, setOpenAlerts] = React.useState<
    "disruptions" | "special-event" | null
  >(null);
  const selectionKey = `${stopId ?? ""}|${tripId ?? ""}|${shapeId ?? ""}|${vehicleId ?? ""}|${routeId ?? ""}`;
  const [prevSelectionKey, setPrevSelectionKey] = React.useState(selectionKey);
  if (prevSelectionKey !== selectionKey) {
    setPrevSelectionKey(selectionKey);
    setOpenAlerts(null);
  }
  const {
    color: _route_color,
    longName,
    textColor: _route_text_color,
    type,
  } = route ?? {};
  const routeColor = _route_color ? `#${_route_color}` : COLORS.unknown.color;
  const routeTextColor = _route_text_color
    ? `#${_route_text_color}`
    : COLORS.white;

  // A representative trip per route and per route|direction, for selections whose live trip isn't in the static
  // feed (V/Line). Per direction because the route-level pick is direction-blind, and the opposite direction
  // shares none of a tram's stops.
  const routeRepTrip = React.useMemo(() => {
    const best = new Map<string, { score: number; trip: string }>();
    const consider = (key: string, trip: string, score: number) => {
      const cur = best.get(key);
      if (!cur || score > cur.score) best.set(key, { trip, score });
    };
    if (shapeDetails)
      for (const m of shapeDetails.values()) {
        if (!m.routeId || !m.tripId) continue;
        const score = (m.kind === ShapeKind.Default ? 1e6 : 0) + (m.trips ?? 0);
        consider(m.routeId, m.tripId, score);
        if (m.direction != null)
          consider(`${m.routeId}|${m.direction}`, m.tripId, score);
      }
    const out = new Map<string, string>();
    for (const [key, v] of best) out.set(key, v.trip);
    return out;
  }, [shapeDetails]);

  const selectedMeta = shapeId ? shapeDetails?.get(shapeId) : undefined;
  const isBareVariant = !!trip && !vehicle && !departure && !stop;
  // Trains' platform-variant group; null for trams and buses.
  const selGroup = selectedMeta?.parentGroup ?? null;

  // A grouped variant aggregates across its distinct patterns: total trips, OR-ed weekday mask, and the widest
  // validity window.
  let variantTripsTotal = selectedMeta?.trips ?? 0;
  let variantDaysMask = selectedMeta?.days ?? 0;
  let validFrom = selectedMeta?.validity?.[0] ?? null;
  let validTo = selectedMeta?.validity?.[1] ?? null;
  let mergedPatternCount = 0;
  if (isBareVariant && selGroup != null && shapeDetails) {
    const byPattern = new Map<
      number,
      { days: number; from: string | null; to: string | null; trips: number }
    >();
    for (const m of shapeDetails.values()) {
      if (m.parentGroup !== selGroup) continue;
      byPattern.set(m.pattern, {
        trips: m.trips,
        days: m.days,
        from: m.validity?.[0] ?? null,
        to: m.validity?.[1] ?? null,
      });
    }
    mergedPatternCount = byPattern.size;
    variantTripsTotal = 0;
    variantDaysMask = 0;
    validFrom = null;
    validTo = null;
    for (const v of byPattern.values()) {
      variantTripsTotal += v.trips;
      variantDaysMask |= v.days;
      if (v.from && (!validFrom || v.from < validFrom)) validFrom = v.from;
      if (v.to && (!validTo || v.to > validTo)) validTo = v.to;
    }
  }
  // The period chip: hidden once expired, the start date while upcoming, the expiry date while active.
  const variantPeriod = servicePeriodStatus(validFrom, validTo, melbTodayStr());
  const isMergedVariant = mergedPatternCount >= 2;

  const variantTrips = !vehicle && variantTripsTotal;
  const variantDays = formatDays(variantDaysMask);

  const {
    accessible: _accessible,
    airConditioned: _airConditioned,
    image,
    label: _label,
    name,
    ids: _ids,
  } = (vehicleId && getFleet(type, vehicleId)) || {};
  const label = _label || vehicle?.vehicle?.label || "";
  const labelName = name && label ? `${name} (${label})` : label;
  const ids =
    _ids?.map((id) => id.id).join(", ") ||
    vehicle?.vehicle?.id ||
    departure?.vehicleRef ||
    (departure?.vehicleNo != null ? String(departure.vehicleNo) : undefined);
  const units = _ids?.map((id) => id.unit).join(", ");

  const isTram = route?.type === RouteType.Tram;

  // The live run pattern, resolved before the header so a V/Line run can supply the headsign. Skipped where it
  // can't pay off, since a PTV round trip can hang ~10 s: trams get TramTracker instead, and a bare variant
  // isn't a running service.
  const wantRunPattern = !isTram && !isBareVariant;
  const { pattern, loading: patternLoading } = useRunPattern(
    wantRunPattern ? tripId : null,
    startDate,
    vehicleId || null,
    routeId,
    startTime,
  );

  // GTFS-R per-stop delays, for the estimates the PTV pattern lacks.
  const tripStopDelays = useTripStopDelays(vehicle ? tripId : null);

  // TramTracker's predictions for any selected tram with a fleet number — live, or a "dummy" departure — keyed
  // by GTFS stop_id, with the running variant suffix.
  const ttRun = useTramTrackerRun(isTram && vehicleId ? vehicleId : null);
  const direction_id =
    trip?.direction_id ?? (vehicleMeta?.direction as Direction);
  // The trip driving a non-merged timeline: the selection's own, else the route's representative for the known
  // direction. A TramTracker-only tram has no GTFS direction, and route 70's direction-blind pick shared no
  // stops with a city-bound tram. A direction counts only when the run has stops and TramTracker stated one.
  const ttRunUp = ttRun.stops.length > 0 ? ttRun.up : null;
  const repTripDirection =
    direction_id ?? (ttRunUp == null ? null : ttRunUp ? 1 : 0);
  const gtfsTripId =
    tripId ??
    (routeId
      ? ((repTripDirection != null
          ? routeRepTrip.get(`${routeId}|${repTripDirection}`)
          : undefined) ?? routeRepTrip.get(routeId))
      : undefined);
  // The route's representative trip standing in: worth drawing, never to be timed.
  const usingRepTrip = !tripId && gtfsTripId != null;
  // Null when no source knows it, which isn't the same as a mismatch (see patternShapeId).
  const tripShape =
    _shapeId ?? (gtfsTripId ? tripShapeMap?.get(gtfsTripId) : undefined) ?? null;
  // A variant was picked and nothing identifies a journey, so show its stopping pattern, not a dated run. The
  // representative trip is real, and dating it printed The Overland's Adelaide 07:25 for a variant nobody had
  // asked the timetable of.
  const variantOnly = !!trip && !vehicle && !departure;

  // TramTracker follows the physical tram, so once it moves to its next run its predictions belong to another
  // trip. Overlay only while its route and direction still match the selected trip (Up ↔ direction_id), and
  // suppress only on a positive mismatch: an unstated direction can't be one (tram 2075 lost every estimate
  // when "unknown" read as "down").
  const ttRunHasStops = ttRun.stops.length > 0;
  const ttRunDirection = ttRunUp;
  // ...and not one of this tram's own later runs, which share its route and direction (tram 3009's 03:14
  // service showed an estimate from two hours earlier). Tested against the sweep's `upcoming` rather than the
  // feed's trip, which goes stale (tram 170's fix was 18 minutes old).
  const laterRuns = vehicleId
    ? sweptShapes.byFleet.get(vehicleId)?.upcoming
    : null;
  const onThisTramsRun = !(
    tripId && (laterRuns ?? []).some((run) => run.tripId === tripId)
  );
  const onSelectedTrip =
    onThisTramsRun &&
    (ttRun.routeNo === "" ||
      ((route?.shortName == null ||
        routeBase(ttRun.routeNo) === routeBase(route.shortName)) &&
        (direction_id == null ||
          ttRunDirection == null ||
          ttRunDirection === (Number(direction_id) === 1))));
  // The run's stops ahead, making TramTracker authoritative for the stop pattern as well as the times (see
  // applyTramTrackerPattern). Same onSelectedTrip gate, and off for a merged variant, whose timeline is a union
  // of patterns. The stops behind are merged in below.
  const tramTrackerRunStops =
    onSelectedTrip && !isMergedVariant ? ttRun.stops : EMPTY_TT_STOPS;
  const tramTrackerSuffix = onSelectedTrip ? ttRun.suffix : "";
  // Same gate: a tram that has moved on carries that run's alerts.
  const tramTrackerSpecialEvent = onSelectedTrip && ttRun.hasSpecialEvent;
  // The hatch counts messages, not the flag, so a flagged run with no message reads "Special Event".
  const specialEventMessage = ttRun.specialEventMessage;
  const specialEventCount =
    tramTrackerSpecialEvent && specialEventMessage ? 1 : 0;

  // Follow the tram: a fleet search or a clicked marker means this tram, so when it turns onto its next run the
  // trip is re-derived from TramTracker's route and direction. Otherwise every overlay switched off at the
  // turnaround, and a "1d" marker opened a panel saying "6" (tram 2122). A departure picked off a board is a
  // specific service, so it doesn't follow.
  const followFleet =
    !!selected.fleet || (!!selected.vehicle && !selected.departure);
  React.useEffect(() => {
    // Needs a real run and a stated direction, which is what picks the next trip.
    if (
      !followFleet ||
      !ttRun.routeNo ||
      onSelectedTrip ||
      ttRunDirection == null
    )
      return;
    const hit = findTramRun(
      ttRun.routeNo,
      ttRunDirection,
      routeMap,
      shapeDetails,
    );
    if (!hit) return;
    const {
      routeId: nextRouteId,
      id: nextShapeId,
      headsign: nextHeadsign,
      tripId: nextTripId,
    } = hit;
    // Already on it (the mismatch was something else) — don't loop.
    if (trip?.trip_id === nextTripId) return;
    const directionId = (ttRunDirection ? 1 : 0) as Direction;
    setSelected((prev) => ({
      ...prev,
      trip: {
        trip_id: nextTripId,
        route_id: nextRouteId as Trip["route_id"],
        shape_id: nextShapeId,
        trip_headsign: nextHeadsign,
        direction_id: directionId,
        service_id: "",
      },
      departure: prev.departure
        ? {
            ...prev.departure,
            tripId: nextTripId,
            routeId: nextRouteId,
            routeNumber: ttRun.routeNo,
            destination: getName(RouteType.Tram, nextHeadsign) || ttRun.routeNo,
            directionId,
            shapeId: nextShapeId,
          }
        : prev.departure,
    }));
  }, [
    followFleet,
    onSelectedTrip,
    ttRunHasStops,
    ttRun.routeNo,
    ttRunDirection,
    routeMap,
    shapeDetails,
    trip?.trip_id,
    setSelected,
  ]);

  // A vehicle with no usable static trip — a mislabelled tram, or any tram found by the sweep, which carries only
  // a route — gets the variant matched from its live stops injected as its trip, so the map, timeline, icon
  // and services recover. Skipped once `trip` is set.
  const vehicleTripAbsent =
    !!vehicle &&
    (!_vehicleTrip?.tripId || !tripShapeMap?.has(_vehicleTrip.tripId));
  // A catalogue match pairs one pattern's shape with another's trip (see matchVariantByTramRun), and everything
  // downstream derives the shape from the trip — a 6a to Holmes St drew as the full route 6 — so the shape is
  // injected explicitly.
  const shapeDiffersFromTrip =
    !!vehicle &&
    !!ttRun.matchedShapeId &&
    !!_vehicleTrip?.tripId &&
    tripShapeMap?.get(_vehicleTrip.tripId) !== ttRun.matchedShapeId;
  React.useEffect(() => {
    if (!vehicle || trip || !routeId) return;
    if (!vehicleTripAbsent && !shapeDiffersFromTrip) return;
    const mt = ttRun.matchedTripId;
    const ms = ttRun.matchedShapeId;
    if (!mt || !ms) return;
    setSelected((s) => ({
      ...s,
      trip: {
        trip_id: mt,
        route_id: routeId as Trip["route_id"],
        shape_id: ms,
        trip_headsign: shapeDetails?.get(ms)?.headsign ?? "",
        direction_id: (ttRunDirection ? 1 : 0) as Direction,
        service_id: "",
      },
    }));
    // `trip` is read as an "already injected?" guard, deliberately excluded from deps to avoid re-firing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    vehicle,
    vehicleTripAbsent,
    shapeDiffersFromTrip,
    routeId,
    ttRun.matchedTripId,
    ttRun.matchedShapeId,
    ttRun.up,
    setSelected,
  ]);

  // Debug-only. A TramTracker-only stop already is its StopNo.
  const bridgedStopNos = useTramTrackerStopNos(stopId);
  const tramTrackerStopNos = ttStopNo != null ? [ttStopNo] : bridgedStopNos;

  // Header destination: the headsign, else the PTV run's (regional live trips), else TramTracker's headboard,
  // the only name for a sweep-found tram, gated on the run matching this trip. The sweep keeps it when the
  // per-tram board lookup goes null. The fleet number doubles as `detail`, which is what includes this tram's
  // per-stop predictions.
  const sweptTram = useLiveTrams(
    isTram && !!vehicleId,
    isTram ? vehicleId : null,
  ).byFleet.get(vehicleId ?? "");
  // Per-stop TramTracker estimates for the timeline, merged from two sources: the sweep's accumulated estimates
  // (which keep a stop after the tram has passed it, and stand in for the City Circle, whose runs the per-tram
  // endpoint won't describe) underneath, the live run — which only looks forward — on top. Choosing one left
  // tram 131 with bare schedule behind it (26 of 59 rows). The board's own boarding-stop estimate is left out:
  // on a representative trip it can map to the wrong occurrence of a stop.
  const sweptByStop = React.useMemo(() => {
    const out = new Map<string, string>();
    for (const estimate of sweptTram?.estimates ?? [])
      out.set(estimate.stopId, estimate.estimated);
    return out;
  }, [sweptTram]);
  // The stop the marker is heading for, so the timeline's current stop is the same stop (see StopTimeline's
  // currentStopId). Gated on the run being this trip: a later run calls at the same stops, and tram 3009's
  // 03:14 timeline marked as current the stop it was at on the run before.
  const sweptNextStopId = React.useMemo(
    () =>
      onSelectedTrip && sweptTram?.nextStopNo != null
        ? (TRAM_STOP_MAP[sweptTram.nextStopNo] ?? null)
        : null,
    [onSelectedTrip, sweptTram],
  );
  const tramTrackerByStop = React.useMemo(() => {
    if (!onSelectedTrip) return EMPTY_TT_BY_STOP;
    if (sweptByStop.size === 0) return ttRun.byStop;
    if (ttRun.byStop.size === 0) return sweptByStop;
    const merged = new Map(sweptByStop);
    for (const [stopId, estimated] of ttRun.byStop)
      merged.set(stopId, estimated);
    return merged;
  }, [onSelectedTrip, ttRun.byStop, sweptByStop]);
  // The run's stop list, both halves: the sweep's accumulated estimates are where the tram has been, the live
  // run where it is going (the fresher word on a stop in both). But only when TramTracker describes the run
  // with a plan: otherwise the stops held are just the boards that caught the tram, and cutting the timeline to
  // that sample is worse than the timetable — W8s (959, 983, 1010) never get a plan, and route 30's tram 247
  // was cut to its four board sightings. Those trams keep the scheduled pattern with TramTracker's times.
  const tramTrackerPlanKnown = ttRun.planKnown || !!sweptTram?.planKnown;
  const tramTrackerStops = React.useMemo(() => {
    if (!tramTrackerPlanKnown) return EMPTY_TT_STOPS;
    if (sweptByStop.size === 0 || !onSelectedTrip || isMergedVariant)
      return tramTrackerRunStops;
    const ahead = new Set(tramTrackerRunStops.map((stop) => stop.stopId));
    const behind = [...sweptByStop]
      .filter(([stopId]) => !ahead.has(stopId))
      .map(([stopId, estimated]) => ({ stopId, estimated }))
      .sort((a, b) => a.estimated.localeCompare(b.estimated));
    if (behind.length === 0) return tramTrackerRunStops;
    return [...behind, ...tramTrackerRunStops];
  }, [
    tramTrackerPlanKnown,
    sweptByStop,
    onSelectedTrip,
    isMergedVariant,
    tramTrackerRunStops,
  ]);
  // Whether the list begins at the run's first stop (see TramSighting.runStartKnown). If so, the timeline ends
  // the run at TramTracker's first named stop too; if not, the schedule supplies the leg behind the tram.
  const tramTrackerFromStart = onSelectedTrip && !!sweptTram?.runStartKnown;
  const tramTrackerDestination = onSelectedTrip
    ? (ttRun.destination ?? sweptTram?.destination ?? null)
    : // The feed tags route 30 trams with the reverse leg; a vehicle keeps the boards' destination.
      vehicle && !departure
      ? (sweptTram?.destination ?? null)
      : null;
  const trip_headsign =
    // First for a tram, as the only observed destination: the trip below is often a representative pattern, so its
    // headsign is where the pattern ends (a 72 short-working to Arts Precinct titled itself "Melbourne
    // University").
    tramTrackerDestination ??
    trip?.trip_headsign ??
    vehicleMeta?.headsign ??
    // PTV's run destination is a terminus stop name ("Malvern Rd/High St #53"), cleaned like one; undefined
    // rather than "" so the chain can still fall back.
    (pattern?.destination ? formatStopName(pattern.destination) : undefined) ??
    departure?.destination;
  const isStopOnly = !!stop && !trip && !vehicle;

  // A bare route/variant selection shows the shape's upcoming Services; clicking one opens that trip, and its
  // timeline takes over.
  const isRouteSelection = !!trip && !vehicle && !departure && !stop;
  // Every shape in the selection's merged variant, the same fan-out the map draws, for the debug chips.
  const groupShapeIds =
    shapeId && fansOutToVariant({ trip, vehicle, departure })
      ? mergeGroupShapeIds(shapeId, shapeDetails ?? new Map())
      : shapeId
        ? [shapeId]
        : [];
  // ...narrowed to the shapes that are actually a line on the map, since a group is mostly reissues of one path
  // (route 96 outbound: six ids, one geometry). See drawnShapeIds.
  const renderedShapeIds = drawnShapeIds(
    groupShapeIds,
    shapeDetails ?? new Map(),
    shapeId,
  );
  // A merged variant's services, one shape per distinct pattern: the endpoint expands each id to its reissues
  // anyway (route 57's four ids all returned the same 77 trips), so only a genuine second pattern adds anything.
  const oneShapePerPattern = (shapeIds: string[]) => {
    const byPattern = new Map<number, string>();
    for (const id of shapeIds) {
      const pattern = shapeDetails?.get(id)?.pattern ?? -1;
      if (!byPattern.has(pattern)) byPattern.set(pattern, id);
    }
    return byPattern.size > 0 ? [...byPattern.values()] : shapeIds;
  };
  const serviceShapeIds = isRouteSelection
    ? oneShapePerPattern(groupShapeIds)
    : undefined;
  // A live vehicle on a variant with no static service today still gets a Services section (ServicesBoard
  // injects the run). Both evidence sets, as the status dot uses: GTFS-R alone missed route 67a trams only
  // TramTracker could see.
  const hasLiveOnVariant =
    isRouteSelection &&
    !!serviceShapeIds?.some(
      (id) => liveShapeIds.has(id) || trackerShapeIds.has(id),
    );
  const { data: shapeTrips, loading: shapeTripsLoading } =
    useShapeTrips(serviceShapeIds);
  // A selected vehicle shows its own run chain: the GTFS block of its current trip, plus that trip when the block
  // doesn't cover it (an added run, or a blockless tram or bus). Keyed on the vehicle's current trip, not a
  // clicked departure's, so the active service always shows; falls back to `tripId`, which the matched tram
  // variant fills in.
  const vehicleBlockTripId =
    _vehicleTrip?.tripId && tripShapeMap?.has(_vehicleTrip.tripId)
      ? _vehicleTrip.tripId
      : tripId;
  const { data: vehicleServices, loading: vehicleServicesLoading } =
    useVehicleServices(vehicle ? vehicleBlockTripId : undefined);
  // Resolved unconditionally: whether the current-run row needs it depends on `serviceTrips`, computed later.
  const currentRunOrigin = useTripOrigin(
    isTram ? (sweptTram?.tripId ?? null) : null,
  );
  const serviceTrips = vehicle ? vehicleServices : shapeTrips;
  const servicesLoading = vehicle ? vehicleServicesLoading : shapeTripsLoading;
  // Trips presented as StopDepartures, so the departures-board row and its click handling are reused. The
  // running trip is told apart from the rest of the chain; null when unidentified, so no row claims to be it.
  const runningTripId = _vehicleTrip?.tripId ?? sweptTram?.tripId ?? null;
  const serviceRows: StopDeparture[] = serviceTrips.flatMap((t) => {
    const rid = t.routeId ?? routeId;
    // No scheduled origin means no row: a Services row IS a scheduled departure time.
    if (!rid || !t.scheduled) return [];
    const r = routeMap?.get(rid) ?? route;
    return [
      {
        // Every row in a block chain names this vehicle, so a click keeps following it; all but the running one are
        // `future`, so only that one reads LIVE.
        ...(vehicle && vehicleId
          ? { vehicleRef: vehicleId, future: t.id !== runningTripId }
          : {}),
        tripId: t.id,
        routeId: rid,
        routeType: r?.type ?? -1,
        routeNumber: r?.shortName ?? "",
        destination: t.headsign ?? "",
        directionId: t.directionId ?? null,
        shapeId: t.shapeId ?? shapeId ?? null,
        scheduled: t.scheduled,
        // A Services row's `scheduled` IS the trip's origin, so its running window is [scheduled, end].
        endScheduled: t.end,
        // So the board can pair the origin time with a live estimate for the same stop (see ServicesBoard).
        originStopId: t.originStopId ?? null,
        serviceDate: t.serviceDate,
        estimated: null,
        // Not scheduled today → an amber UNSCHEDULED dot, not LIVE.
        unscheduled: t.unscheduled,
      },
    ];
  });
  // The tram's later runs, from the sweep: boards name a tram for runs it hasn't started (57% of trams had
  // one). Rendered without a trip or shape, with `estimated` set so the row counts down rather than reading as
  // verified schedule. Gated on the sweep having the tram, not on later runs: the current-run correction below
  // is what puts TramTracker's headboard on the active row (a 6a otherwise read "6 Moreland").
  if (isTram && sweptTram) {
    const tramRouteByCode = new Map<string, Route>();
    if (routeMap)
      for (const candidate of routeMap.values())
        if (candidate.type === RouteType.Tram) {
          const code = getRouteCode(candidate);
          if (code) tramRouteByCode.set(code, candidate);
        }
    // The current run, listed with the later ones: the block lookup keys off the selected trip, so selecting a
    // later run would otherwise replace the current row with itself.
    const current = sweptTram.tripId ? sweptTram : null;
    const currentRoute = current
      ? tramRouteByCode.get(current.routeNo)
      : undefined;
    // TramTracker is authoritative for what a tram displays, so its headboard overwrites the GTFS row for the run
    // it's on — or the tram reads "58a, West Coburg - Bus around works" in search and "58, West Coburg" here.
    // Located by the vehicle's trip (the sweep's match, else the feed's), since an unmatched tram's feed row is
    // exactly the one with the wrong headboard (tram 2065).
    const existing = runningTripId
      ? serviceRows.find((row) => row.tripId === runningTripId)
      : undefined;
    // Only while the headboard is about the row's own route: the feed can still have the tram on the run it just
    // finished, and mixing them invents routes (tram 5002, feed-tagged 6 and headboarded "1d", read "6d").
    const existingRoute = existing
      ? routeMap?.get(existing.routeId)
      : undefined;
    // ...and only while it's about THIS run: near a trip's end TramTracker has already flipped it to the next one
    // (see headboardNamesNextRun), which made the current row a copy of the later one (tram 2076 listed "67
    // Carnegie" twice). Then the row keeps its trip's headsign and shape-implied suffix.
    const headboardFlipped = headboardNamesNextRun(sweptTram);
    if (
      existing &&
      existingRoute &&
      getRouteCode(existingRoute) === sweptTram.routeNo
    ) {
      if (!headboardFlipped) {
        existing.destination = getName(RouteType.Tram, sweptTram.destination);
        existing.suffix = sweptTram.headBoardRouteNo.replace(/^\d+/, "");
      }
      existing.routeNumber = sweptTram.routeNo;
      // Naming the vehicle is what makes the row read LIVE.
      existing.vehicleNo = sweptTram.vehicleNo;
      existing.vehicleRef = String(sweptTram.vehicleNo);
    } else if (
      !existing &&
      current &&
      currentRoute &&
      (currentRunOrigin?.scheduled || current.predicted)
    ) {
      // The run's origin, the same quantity as the block row for this service: this row only appears once a later
      // run is selected, and stating the next stop instead swapped one number for another (tram 6063: 17:24, then
      // 17:40). Until the origin resolves, the next-stop prediction stands in and reads as live.
      serviceRows.push({
        tripId: current.tripId ?? "",
        routeId: currentRoute.id,
        routeType: RouteType.Tram,
        routeNumber: current.routeNo,
        // The trip's own headsign once the headboard has moved on to the next run; the headboard until the origin
        // resolves.
        destination: getName(
          RouteType.Tram,
          headboardFlipped && currentRunOrigin?.headsign
            ? currentRunOrigin.headsign
            : current.destination,
        ),
        directionId: current.up == null ? null : current.up ? 1 : 0,
        shapeId: current.shapeId,
        scheduled: currentRunOrigin?.scheduled ?? current.predicted!,
        endScheduled: currentRunOrigin?.end,
        estimated: currentRunOrigin ? null : current.predicted,
        // No origin without a matched trip: the run is real but has no scheduled start, so the board prints no
        // scheduled column and the dot reads UNSCHEDULED.
        unscheduled: currentRunOrigin ? currentRunOrigin.unscheduled : true,
        vehicleNo: current.vehicleNo,
        vehicleRef: String(current.vehicleNo),
        // Unset when flipped, so the row falls back to its shape's own variant (see DepartureRow).
        suffix: headboardFlipped
          ? undefined
          : current.headBoardRouteNo.replace(/^\d+/, ""),
      });
    }
    for (const next of sweptTram.upcoming ?? []) {
      const nextRoute = tramRouteByCode.get(next.routeNo);
      if (!nextRoute) continue;
      // Skip runs the rows above already cover: by trip id first, since the sweep and GTFS name the same run
      // differently ("Federation Square" vs "Flinders Street Station - Stop 13"); else route, cleaned destination
      // and minute.
      const nextDestination = getName(RouteType.Tram, next.destination);
      const existingNext = next.tripId
        ? serviceRows.find((row) => row.tripId === next.tripId)
        : serviceRows.find(
            (row) =>
              row.routeNumber === next.routeNo &&
              row.destination === nextDestination &&
              row.scheduled.slice(0, 16) === next.at.slice(0, 16),
          );
      // Overwritten in place, like the current run: the row reads the way the headboard will.
      if (existingNext) {
        existingNext.destination = nextDestination;
        existingNext.suffix = next.headBoardRouteNo.replace(/^\d+/, "");
        existingNext.routeNumber = next.routeNo;
        existingNext.vehicleNo = sweptTram.vehicleNo;
        existingNext.vehicleRef = String(sweptTram.vehicleNo);
        existingNext.future = true;
        continue;
      }
      serviceRows.push({
        // Clicking opens the matched trip's timetable; with no match the row shows but isn't selectable.
        tripId: next.tripId ?? "",
        routeId: nextRoute.id,
        routeType: RouteType.Tram,
        routeNumber: next.routeNo,
        destination: nextDestination,
        directionId: next.directionId,
        shapeId: next.shapeId,
        scheduled: next.at,
        serviceDate: next.serviceDate ?? undefined,
        estimated: next.at,
        // Named so a click keeps following the tram, but `future`, so it doesn't read as LIVE.
        vehicleNo: sweptTram.vehicleNo,
        vehicleRef: String(sweptTram.vehicleNo),
        future: true,
        suffix: next.headBoardRouteNo.replace(/^\d+/, ""),
      });
    }
  }

  // A clicked departure the chain doesn't include (a tram has no block chain) is appended, deduplicated by trip
  // id, else route + destination + minute (TramTracker rows carry no trip id).
  if (vehicle && departure) {
    const dep = departure;
    const dup = serviceRows.some(
      (r) =>
        (!!r.tripId && !!dep.tripId && r.tripId === dep.tripId) ||
        (r.routeNumber === dep.routeNumber &&
          r.destination === dep.destination &&
          r.scheduled.slice(0, 16) === dep.scheduled.slice(0, 16)),
    );
    if (!dup) serviceRows.push(dep);
  }
  // Chronological, on the time a row displays (the estimate, else the schedule): rows arrive in construction
  // order, which put tram 1010's 13:27 above a 13:10 appended after it.
  serviceRows.sort((a, b) =>
    (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled),
  );
  // Everything about the selected stop in one request: the held-back list fields plus TramTracker's record and
  // its resolved connections.
  const stopDetail = useStopDetail(stop?.id ?? null);
  // TramTracker detail for a stop selection: a GTFS stop carries it on its own record; a TramTracker overlay
  // stop has no GTFS id, so it is asked for by StopNo and lands in the same fields.
  const overlayOnly = selected.ttStop?.stopNo;
  const stopInfo = useStopInfo(overlayOnly ? "" : null, overlayOnly);
  const ttDetail = overlayOnly ? stopInfo : stopDetail?.tramTracker;
  const connections = overlayOnly
    ? stopInfo?.connections
    : stopDetail?.connections;
  const {
    cityDirection,
    easyAccess,
    flagStopNo,
    name: _name,
    shelter,
    ytShelter,
  } = ttDetail ?? {};
  // The passenger stop number: TramTracker's flag number, else the tram "#45" from the GTFS name, else a bus
  // stop's PTV flag — never stop_code, which copies stop_id. From the debug overlay, TramTracker's flag only.
  const stopNumber = selected.ttDebug
    ? flagStopNo
    : flagStopNo || stop?.stopNumber || (stop ? busStopNumber(stop) : null);

  // Header accessibility: for a tram, TramTracker's live low-floor flag for the actual vehicle, else its fleet
  // class; for a stop, its own (TramTracker easyAccess, then GTFS wheelchair_boarding). `??` keeps a live
  // `false` (a high-floor tram) over the class default.
  const accessible =
    ttRun.lowFloor ??
    _accessible ??
    easyAccess ??
    stopDetail?.wheelchairBoarding === WheelchairBoarding.Accessible;
  const airConditioned = ttRun.airConditioned ?? _airConditioned;
  const tripDirection =
    direction_id != null ? directionLabels[direction_id] : null;
  // A stop selection shows the stop's own direction, derived at ingest (scripts/build-stop-directions.ts) since
  // GTFS puts none on stops. Termini, loops and station-level rail have none; replacement-bus stops are
  // excluded.
  const wantsStopDirection =
    isStopOnly && !!stop && !isRailReplacementStop(stop);
  const platformDir = wantsStopDirection
    ? (stopDetail?.directionId ?? null)
    : null;
  const direction = selected.ttDebug
    ? null
    : (tripDirection ??
      (platformDir != null ? directionLabels[platformDir] : null));

  // Named the way the map labels it: TramTracker's name where there is one, the feed's in debug mode.
  const title =
    (trip_headsign && getName(type ?? RouteType.Bus, trip_headsign)) ||
    // The stop already carries TramTracker's name where it has one; `_name` is for an overlay stop with no GTFS
    // record.
    formatStopName(_name ?? stop?.name) ||
    // "N/A", matching the search row.
    "N/A";
  // "Platform X" for a metro platform; regional platforms carry no platform_code, and replacement-bus stops
  // carry a bogus one ("Replacement bus").
  const platformText =
    stop?.platformCode && !isRailReplacementStop(stop)
      ? `Platform ${stop.platformCode}`
      : null;
  const subtitle = [longName ?? cityDirection, platformText]
    .filter(Boolean)
    .join(" · ");
  const selectedKind = shapeId ? shapeDetails?.get(shapeId)?.kind : undefined;
  // No headboard source: GTFS-R states a trip, not a headboard.
  const sweptSuffix = undefined;
  // A resolved TramTracker run is authoritative even with no suffix — an empty answer means "main route", not
  // "unknown" — matching the map.
  const knownTramVariant =
    sweptSuffix != null || (onSelectedTrip && ttRun.routeNo !== "");
  // A trip that resolved to no shape defaults to the variant suffix (the main route's shape almost always
  // resolves); one not resolved yet gets none, so the header doesn't flash "<route>a". Same rule as the map
  // and search.
  const shapeResolved =
    !!shapeId || (!!tripId && !!shapelessTripIds?.has(tripId));
  // `??`, not `||`: TramTracker stating no variant ("86") is an answer (with `||`, tram 6038's "86" run opened
  // as "86d"). And a departure's letter belongs to its own route, or tram 5002's "1d" row read "6d".
  const departureSuffix =
    departure && (!departure.routeId || departure.routeId === routeId)
      ? departure.suffix
      : undefined;
  // The server's isMain for the vehicle's own shape, which the map badge reads; shapeDetails is lazily filled,
  // so deriving it here printed "109" beside a marker reading "109a". Other shapes still ask shapeDetails.
  const liveKey = _vehicle?.id ?? _vehicleTrip?.tripId;
  const liveMeta = liveKey
    ? (vehicleMetaMap?.get(liveKey) ?? vehicleMetaMap?.get(ghostKey(liveKey)))
    : undefined;
  const selectedIsMain =
    (liveMeta?.shapeId === shapeId ? liveMeta?.isMain : undefined) ??
    isMainShape(shapeId, shapeDetails, mainShapeIds);

  const iconSuffix = knownTramVariant
    ? (sweptSuffix ?? tramTrackerSuffix)
    : (departureSuffix ??
      (shapeResolved
        ? variantSuffix(
            selectedKind,
            route ? route.type : RouteType.Bus,
            selectedIsMain,
          )
        : ""));

  // Debug only: what each source says, before the panel picks one — otherwise the value it drops is invisible.
  const gtfsHeadsign = trip?.trip_headsign ?? vehicleMeta?.headsign ?? null;
  // Claims a variant only when a shape resolved; otherwise this read "59a" for a vehicle with no trip at all.
  const gtfsRouteLabel = route
    ? `${route.shortName ?? route.id}${
        shapeResolved
          ? variantSuffix(selectedKind, route.type, selectedIsMain)
          : ""
      }`
    : null;
  const tramTrackerRouteLabel = ttRun.routeNo
    ? `${ttRun.routeNo}${ttRun.suffix}`
    : null;

  // Debug only: where the trip id came from and how strong it is — for a tram the trip is a match, and a wrong
  // one looks exactly like a right one.
  const feedTripId = _vehicleTrip?.tripId ?? null;
  const sweepTripId = sweptTram?.tripId ?? null;
  // A swept vehicle's "feed" trip is the sweep's own answer (maps.tsx injects it).
  const fromSweep = !!vehicleId && approximateIds.has(vehicleId);
  // Which mechanism produced the id, checked most specific first (a clicked departure, the sweep's assignment,
  // the feed's), and named with the method that found it.
  const sweepVia = `sweep · ${sweptTram?.tripMatch?.via ?? "unmatched"}`;
  const tripSource = !tripId
    ? gtfsTripId
      ? "route representative"
      : null
    : departure?.tripId === tripId
      ? "clicked row"
      : fromSweep && sweepTripId === tripId
        ? sweepVia
        : !fromSweep && feedTripId === tripId
          ? "GTFS-R feed"
          : ttRun.matchedTripId === tripId
            ? "TramTracker run"
            : sweepTripId === tripId
              ? sweepVia
              : "variant match";
  const sweptTripMatch = sweptTram?.tripMatch ?? null;
  const secs = (ms: number) =>
    Math.abs(ms) >= 3600_000
      ? `${Math.round(ms / 3600_000)}h`
      : `${Math.round(ms / 1000)}s`;
  // A "stop + time" match has only the method and delta — that thinness is the point: it's the weaker tier.
  const tripEvidence = sweptTripMatch
    ? [
        sweptTripMatch.via,
        sweptTripMatch.planStops != null
          ? `${sweptTripMatch.planStops} stops`
          : null,
        // "catalogue": not scheduled today, so the trip's times are an expired day's.
        sweptTripMatch.tier,
        Number.isFinite(sweptTripMatch.deltaMs)
          ? `Δ${secs(sweptTripMatch.deltaMs)}`
          : "Δ—",
        // Rank > 1 means another tram took its first choice.
        sweptTripMatch.rank != null
          ? `#${sweptTripMatch.rank}/${sweptTripMatch.candidates}`
          : null,
        sweptTripMatch.rank == null
          ? null
          : sweptTripMatch.marginMs == null
            ? "sole"
            : `+${secs(sweptTripMatch.marginMs)}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  // Agreement is only real corroboration for a feed-placed vehicle; a swept one's feed trip is the sweep's.
  const tripAgreement = fromSweep
    ? "sweep-placed"
    : !feedTripId
      ? "no feed trip"
      : !sweepTripId
        ? "no sweep trip"
        : feedTripId === sweepTripId
          ? "feed = sweep"
          : "feed ≠ sweep";

  // A live vehicle's target is handled in FocusButton (follow mode), which reads the moving position itself.
  const latLng = React.useMemo(() => {
    // TramTracker's own coordinate wins where the selection carries one: on a bridged stop, the gap between the two
    // is what the overlay exists to show.
    const ttStop = selected.ttStop;
    if (ttStop) return { lat: ttStop.lat, lng: ttStop.lon };
    return stop ? { lat: stop.lat ?? 0, lng: stop.lon ?? 0 } : null;
  }, [stop, selected.ttStop]);

  // A static selection's Focus is one-shot: re-centre and re-arm the list auto-scroll, like a fresh selection.
  const focusPosition = React.useCallback(() => {
    if (!map || !latLng) return;
    setAutoFocus(true);
    refocus();
    // flyTo eases pan and zoom together; setZoom + panTo snapped the zoom first, then jumped.
    map.flyTo({
      center: [latLng.lng, latLng.lat],
      zoom: Math.max(map.getZoom() ?? 0, focusZoom()),
      offset: getFitOffset(),
    });
  }, [map, latLng, setAutoFocus, refocus]);

  const shapeGeom = shapeId ? shapesMap?.get(shapeId) : undefined;
  const focusShape = React.useCallback(() => {
    if (!map || !shapeGeom) return;
    setAutoFocus(true);
    refocus();
    const bounds = shapeBounds(shapeGeom);
    if (bounds) map.fitBounds(bounds, { padding: getFitPadding() });
  }, [map, shapeGeom, setAutoFocus, refocus]);

  // Tapping a stop row exits follow mode (the map would snap back on the next poll); refocus() raises the
  // mobile sheet to mid so the stop is visible.
  const onFocusStop = React.useCallback(
    ({ lat, lng }: LatLng) => {
      if (!map) return;
      setAutoFocus(false);
      refocus();
      map.flyTo({
        center: [lng, lat],
        zoom: Math.max(map.getZoom() ?? 0, focusZoom()),
        offset: getFitOffset(),
      });
    },
    [map, setAutoFocus, refocus],
  );

  // A service date anchors GTFS times to a real day: a live vehicle's run date, a clicked departure's, or — for a
  // sweep-found tram with no GTFS-R date — the Services row for the same trip. Not for an unscheduled row: a
  // catalogue fallback's trip expired days ago, and dating its 05:22 would print a fictional timetable.
  const matchedServiceDate = serviceRows.find(
    (row) => row.tripId === gtfsTripId && !row.unscheduled,
  )?.serviceDate;
  // A tram's schedule renders only when the SWEEP matched the trip shown: the feed's binding is unvalidated (it
  // has put trams on the reverse leg of eight routes, and on expired trips), while the sweep's is a matched stop
  // pattern settled across the fleet. Without it the rows keep TramTracker's estimates and lose only the
  // scheduled column. Trams only; a clicked departure carries its own date.
  const sweepMatchedTrip =
    !!sweptTram?.tripId && gtfsTripId === sweptTram.tripId;
  // The sweep's tripServiceDate next: it survives time travel, unlike the feed's startDate (missing for 58% of
  // trams) and the Services board's, which resolves against today (tram 6015 on 11 Sep showed every row
  // untimed). Failing that, the feed's own claim when it names this trip and dates it: the map already places
  // the marker from it, and refusing it left every tram untimed while TramTracker was down.
  const feedDatedTrip =
    !!startDate && !!_vehicleTrip?.tripId && gtfsTripId === _vehicleTrip.tripId;
  const vehicleServiceDate =
    isTram && !!vehicleId && !sweepMatchedTrip && !feedDatedTrip
      ? null
      : (startDate ?? sweptTram?.tripServiceDate ?? matchedServiceDate ?? null);

  const {
    timelineStops,
    hasTimes,
    loading: gtfsLoading,
  } = useTimelineStops({
    gtfsTripId,
    variantShapeIds: isMergedVariant ? serviceShapeIds : undefined,
    pattern,
    tripStopDelays,
    tramTrackerByStop,
    // Off: GTFS-R estimates are never silenced for trams (see tramTrackerDriving).
    tramTrackerDriving: false,
    tramTrackerStops,
    tramTrackerFromStart,
    // With no estimates behind the tram, the run so far is drawn from the pattern the map draws rather than the
    // trip's, which a catalogue match borrows from another pattern (55 of 346 trams). Only when the two are known
    // to differ: an unreported trip used to read as "differs" and fetched a second stop list.
    patternShapeId:
      isTram && shapeId && gtfsTripId && tripShape != null && tripShape !== shapeId
        ? shapeId
        : null,
    stopMap,
    // No date for a representative pattern (anchoring it to the vehicle's startDate printed a stand-in's whole
    // timetable for trams 2020 and 2099), nor for an unscheduled departure, whose date is wherever
    // getTripOrigins anchored it. TramTracker's estimates are untouched; only the scheduled column goes.
    serviceDate:
      usingRepTrip || variantOnly || departure?.unscheduled
        ? null
        : (departure?.serviceDate ?? vehicleServiceDate),
  });
  // Publish the corrected pattern so the map's stop layer matches the timeline (see setTramPattern); cleared
  // whenever TramTracker isn't driving it.
  const tramPatternToken =
    tramTrackerStops.length > 0 && vehicleId ? vehicleId : null;
  React.useEffect(() => {
    if (!tramPatternToken) {
      setTramPattern(null);
      return;
    }
    setTramPattern({
      token: tramPatternToken,
      stopIds: timelineStops
        .filter((row) => !row.skipped && row.stopId)
        .map((row) => row.stopId as string),
    });
    return () => setTramPattern(null);
  }, [tramPatternToken, timelineStops]);

  const timelineLoading = patternLoading || gtfsLoading;
  // Nothing live to wait on for a tram any more — the timeline is the schedule either way.
  const stopsBadgeLoading = timelineLoading;

  // Stops fills, and Services is capped but grows into spare space, until the user drags the divider (reset on
  // the next selection).
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const stopsSectionRef = React.useRef<HTMLDivElement>(null);
  const servicesSectionRef = React.useRef<HTMLDivElement>(null);
  const alertsRef = React.useRef<HTMLDivElement>(null);
  const {
    primaryStyle: stopsStyle,
    secondaryStyle: servicesStyle,
    dividerProps: servicesDividerProps,
    isManual: servicesManual,
    canResize: servicesResizable,
    alertsMax,
  } = useResizableSecondary(
    bodyRef,
    stopsSectionRef,
    servicesSectionRef,
    // Re-measure when the list mounts, either list's length changes, or an alert opens or closes.
    `${timelineStops.length}:${serviceRows.length}:${hasLiveOnVariant}:${timelineLoading}:${openAlerts}`,
    // A manual split resets on a new variant or an alert toggle.
    `${shapeId}:${openAlerts}`,
    alertsRef,
  );

  // A banner appearing pushes the list down, but the sheet's body is pinned to its snap height, so the
  // ResizeObserver sees no change and fewer rows show. Re-measure when the banner set changes (they resolve at
  // different times); skipped on mount, which is mid-animation. Mobile only.
  const { remeasure } = React.useContext(SheetContext);
  const alertBanners =
    (panelDisruptions.length > 0 ? 1 : 0) + (tramTrackerSpecialEvent ? 1 : 0);
  const bannersMounted = React.useRef(false);
  React.useEffect(() => {
    if (!bannersMounted.current) {
      bannersMounted.current = true;
      return;
    }
    remeasure();
  }, [alertBanners, remeasure]);

  // Desktop expands an alert in place; the merged layouts select it as a tab.
  const alertsExpand = !bare;

  // Open on desktop: a measured max-height, so it grows into spare space but scrolls before squeezing the
  // primary below its floor. Otherwise a row cell (merged layouts) or a stacked banner (desktop).
  const accordionProps = (variant: "disruptions" | "special-event") =>
    openAlerts === variant && alertsExpand
      ? {
          className: cn(
            "flex min-h-0 flex-col",
            alertsMax != null ? "shrink-0" : "flex-1",
          ),
          style: alertsMax != null ? { maxHeight: alertsMax } : undefined,
        }
      : { className: alertsExpand ? "shrink-0" : "flex-1 min-w-0" };
  // Desktop toggles the accordion; the merged layouts switch to its tab.
  const toggleAlert = (variant: "disruptions" | "special-event") =>
    alertsExpand
      ? setOpenAlerts((o) => (o === variant ? null : variant))
      : setOpenAlerts(variant);

  const [stopsTab, setStopsTab] = React.useState<"stops" | "services">("stops");

  // Stations render in StationInformation, and fleet selections in FleetInformation, which hands a located tram
  // back as a trip.
  if (selected.station) return null;
  // `fleet` survives the locate handoff as a follow-this-tram marker, so only defer to FleetInformation
  // while it hasn't produced a trip yet.
  if (selected.fleet && !selected.trip) return null;
  if (!Object.values(selected).some(Boolean)) return null;

  // Stops render while loading too, so the gap shows a spinner. A selection has stops when it names a trip, has
  // a live TramTracker stop list (a sweep-found tram has no trip), or is a vehicle: a tram at layover gets its
  // route's representative pattern, untimed, matching the map.
  const hasStops =
    (!!tripId || tramTrackerStops.length > 0 || (!!vehicle && !!gtfsTripId)) &&
    (timelineStops.length > 0 || stopsBadgeLoading);
  // Shown while loading too, so the section spins rather than popping in; hasLiveOnVariant covers a variant
  // whose only service is an injected live run.
  const hasServices =
    serviceRows.length > 0 || hasLiveOnVariant || servicesLoading;
  // One spinner while both are empty; per-section spinners once either resolves.
  const bodyLoading =
    (hasStops || hasServices) &&
    timelineStops.length === 0 &&
    serviceRows.length === 0 &&
    !hasLiveOnVariant;
  // The merged layouts fold the sections and any non-empty alert into one tab bar; an alert chosen from a Hatch
  // or its tab (openAlerts) wins over the section tab.
  type BareTab = "stops" | "services" | "disruptions" | "special-event";
  const bareTabs: { key: BareTab; label: string }[] = [];
  if (hasStops) bareTabs.push({ key: "stops", label: "Stops" });
  if (hasServices) bareTabs.push({ key: "services", label: "Services" });
  if (panelDisruptions.length > 0)
    bareTabs.push({ key: "disruptions", label: "Disruptions" });
  if (specialEventCount > 0)
    bareTabs.push({ key: "special-event", label: "Special Events" });
  const wantBareTab = openAlerts ?? stopsTab;
  const bareTab: BareTab | undefined = bareTabs.some(
    (t) => t.key === wantBareTab,
  )
    ? wantBareTab
    : bareTabs[0]?.key;
  const selectBareTab = (key: BareTab) => {
    if (key === "disruptions" || key === "special-event") setOpenAlerts(key);
    else {
      setOpenAlerts(null);
      setStopsTab(key);
    }
  };

  const body = (
    <>
      <Summary className="flex-col">
        <div className="flex items-center gap-2">
          {route && <RouteIcon route={route} size="xl" suffix={iconSuffix} />}
          {stop && (
            <StopIcon
              className="size-6 shrink-0"
              feed={primaryFeed(stop.modes)}
            />
          )}
          {/* A TramTracker-only stop is a tram stop by definition. */}
          {!stop && ttStopNo != null && (
            <StopIcon className="size-6 shrink-0" feed={Feed.Tram} />
          )}
          <div className="group min-w-0 flex-1">
            <Marquee
              auto
              className="block w-full text-lg compact:text-base font-semibold"
            >
              {title}
            </Marquee>
            <Marquee className="block min-h-5 w-full text-sm text-ptv-mid-grey compact:min-h-4 compact:text-xs">
              {subtitle}
            </Marquee>
          </div>
          <div className="flex gap-1">
            {(vehicle || latLng || (trip && shapeGeom)) && (
              <FocusButton
                focusPosition={focusPosition}
                focusShape={focusShape}
                hasPosition={!!latLng}
                isVehicle={!!vehicle}
              />
            )}
            <IconButton label="Close" onClick={() => setSelected({})}>
              <Icon icon={X} />
            </IconButton>
          </div>
        </div>
        {/* min-h-4 reserves a chip row: a stop's chips load async and would otherwise resize the sheet. */}
        <div className="flex min-h-4 items-center gap-2 text-sm flex-wrap compact:text-xs">
          {direction && (
            <Chip icon={Milestone} title="Direction">
              {direction}
            </Chip>
          )}
          {!!variantTrips && variantTrips > 0 && variantDaysMask !== 0 && (
            <Chip icon={Repeat} title="Weekly trips">
              {variantTrips}
            </Chip>
          )}
          {variantDays && (
            <Chip
              icon={CalendarRange}
              // The mask is the pattern's all-time footprint, so on an expired variant it describes days it used to run.
              title={variantPeriod?.ended ? "Ran on" : "Trip days"}
            >
              {variantDays}
            </Chip>
          )}
          {variantPeriod && (
            <Chip
              icon={variantPeriod.starting ? CalendarCheck : CalendarX}
              title={
                variantPeriod.starting
                  ? "Starts"
                  : variantPeriod.ended
                    ? "Ended"
                    : "Until"
              }
            >
              {variantPeriod.date}
            </Chip>
          )}
          {ids && (
            <Chip icon={IdCard} title={"ID" + (ids.includes(",") ? "s" : "")}>
              {ids}
            </Chip>
          )}
          {tramTrackerStopNos.length > 0 && (
            <Chip icon={IdCard} title="TramTracker StopNo(s)">
              {tramTrackerStopNos.join(", ")}
            </Chip>
          )}
          {stopNumber && (
            <Chip icon={Hash} title="Number">
              {stopNumber}
            </Chip>
          )}
          {units && (
            <Chip
              icon={TrainFront}
              title={"Unit" + (units.includes(",") ? "s" : "")}
            >
              {units}
            </Chip>
          )}
          {labelName && (
            <Chip icon={Shapes} title="Class">
              {labelName}
            </Chip>
          )}
          {accessible && <Icon icon={Accessibility} label="Accessible" />}
          {airConditioned && (
            <Icon icon={ThermometerSnowflake} label="Air Conditioned" />
          )}
          {false && startDateTime && (
            <>
              <Chip icon={Calendar1} title="Start date">
                {startDateTime?.toLocaleDateString()}
              </Chip>
              <Chip icon={Clock1} title="Start time">
                {startDateTime?.toLocaleTimeString(undefined, {
                  hour: "numeric",
                  minute: "numeric",
                })}
              </Chip>
            </>
          )}
          {vehicle && <LastUpdated vehicle={vehicle} />}
          {(shelter || ytShelter) && <Icon icon={Umbrella} label="Shelter" />}

          {process.env.NODE_ENV === "development" && debugMode && (
            <>
              {routeId && (
                <Chip icon={Bug} title="Route ID">
                  {routeId}
                </Chip>
              )}
              {/* The shapes being drawn, one per line (reissues collapse, see renderedShapeIds); the trip chip is the
              vehicle's own trip. */}
              {renderedShapeIds.length ? (
                <Chip icon={Bug} title="Shape ID">
                  {joinIds(renderedShapeIds)}
                </Chip>
              ) : null}
              {stopId && (
                <Chip icon={Bug} title="Stop ID">
                  {stopId}
                </Chip>
              )}
              {(() => {
                const tripIds =
                  isRouteSelection && serviceShapeIds?.length
                    ? serviceShapeIds
                        .map((sid) => shapeDetails?.get(sid)?.tripId)
                        .filter((t): t is string => !!t)
                    : tripId
                      ? [tripId]
                      : [];
                return tripIds.length ? (
                  <Chip icon={Bug} title="Trip ID">
                    {joinIds(tripIds)}
                  </Chip>
                ) : null;
              })()}
              {vehicleId && (
                <Chip icon={Bug} title="Vehicle ID">
                  {vehicleId}
                </Chip>
              )}
            </>
          )}
        </div>
        {image && (
          <div className="flex w-fit items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={label} className="block h-8 select-none" src={image} />
          </div>
        )}
      </Summary>
      {/* Sheet peek boundary: the header is the summary shown at the smallest snap. */}
      {bare && <div aria-hidden data-snap="peek" />}
      <div
        className="flex min-h-0 flex-1 flex-col gap-2 px-4"
        ref={bodyRef}
        style={{ paddingBottom: bare ? 0 : "8px" }}
      >
        {/* Disruption and special-event banners, each only when there's something: an accordion on desktop
        (`contents`, so each expands in place), a tab in the merged layouts' even row. */}
        <div className={cn(alertsExpand ? "contents" : "flex flex-row gap-2")}>
          {/* Skipped on the merged layouts while nothing is active (the tab still carries it); desktop keeps it greyed
          as the accordion's only affordance. */}
          {panelDisruptions.length > 0 && !(bare && disruptionsUpcoming) && (
            <div
              ref={
                openAlerts === "disruptions" && alertsExpand
                  ? alertsRef
                  : undefined
              }
              {...accordionProps("disruptions")}
            >
              <Alert
                chevron={alertsExpand}
                count={panelDisruptions.length}
                onClick={() => toggleAlert("disruptions")}
                open={openAlerts === "disruptions"}
                upcoming={disruptionsUpcoming}
                variant="disruption"
              />
              {openAlerts === "disruptions" && alertsExpand && (
                <div className="min-h-0 flex-1 overflow-y-auto pt-2">
                  <Disruptions items={panelDisruptions} routeMap={routeMap} />
                </div>
              )}
            </div>
          )}
          {/* Its count is the number of messages: 0 is a static label, 1 expands. */}
          {tramTrackerSpecialEvent && (
            <div
              ref={
                openAlerts === "special-event" && alertsExpand
                  ? alertsRef
                  : undefined
              }
              {...accordionProps("special-event")}
            >
              <Alert
                chevron={alertsExpand}
                count={specialEventCount}
                onClick={
                  specialEventCount > 0
                    ? () => toggleAlert("special-event")
                    : undefined
                }
                open={openAlerts === "special-event"}
                variant="special-event"
              />
              {openAlerts === "special-event" &&
                alertsExpand &&
                specialEventCount > 0 && (
                  <div className="min-h-0 flex-1 overflow-y-auto pt-2">
                    <p className="text-xs text-subheading">
                      {specialEventMessage}
                    </p>
                  </div>
                )}
            </div>
          )}
        </div>
        {/* Debug: the raw TramTracker JSON for the selected tram. */}
        {openAlerts === null &&
        process.env.NODE_ENV === "development" &&
        debugMode &&
        ttRun.raw ? (
          <div className="shrink-0">
            <pre className="max-h-48 overflow-auto rounded bg-hover p-2 text-[10px] leading-tight text-ptv-black">
              {JSON.stringify(ttRun.raw, null, 2)}
            </pre>
            {/* Each source side by side, the only place the GTFS value the panel overrode is visible. minmax(0,1fr) lets
            the long trip id truncate rather than push a column off the panel. */}
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)] gap-x-2 rounded bg-hover p-2 text-[10px] leading-tight text-ptv-black">
              <dt className="font-semibold">GTFS</dt>
              <dd className={gtfsRouteLabel ? "truncate" : "text-inactive"}>
                {gtfsRouteLabel ?? "—"}
              </dd>
              <dd className={gtfsHeadsign ? "truncate" : "text-inactive"}>
                {gtfsHeadsign ?? "—"}
              </dd>
              <dt className="font-semibold">TramTracker</dt>
              <dd
                className={tramTrackerRouteLabel ? "truncate" : "text-inactive"}
              >
                {tramTrackerRouteLabel ?? "—"}
              </dd>
              <dd className={ttRun.destination ? "truncate" : "text-inactive"}>
                {ttRun.destination ?? "—"}
              </dd>
              {/* When false, every TramTracker value above is ignored — otherwise a silent fallback to GTFS. */}
              <dt className="font-semibold">Matches trip</dt>
              <dd className={onSelectedTrip ? "" : "text-inactive"}>
                {onSelectedTrip ? "yes" : "no"}
              </dd>
              <dd />
              {/* How the trip was arrived at, and what the sweep's match rested on (see tripEvidence). */}
              <dt className="font-semibold">Trip</dt>
              <dd className={tripId ? "truncate" : "text-inactive"}>
                {tripId ?? "—"}
              </dd>
              <dd className={tripSource ? "truncate" : "text-inactive"}>
                {tripSource ?? "—"}
              </dd>
              <dt className="font-semibold">Match</dt>
              <dd
                className={`col-span-2 ${tripEvidence ? "truncate" : "text-inactive"}`}
              >
                {tripEvidence ?? "—"}
              </dd>
              {/* Bold when the two methods disagree, the case worth looking at. */}
              <dt className="font-semibold">Feed</dt>
              <dd
                className={`col-span-2 ${
                  tripAgreement === "feed ≠ sweep"
                    ? "font-semibold"
                    : tripAgreement === "feed = sweep"
                      ? ""
                      : "text-inactive"
                }`}
              >
                {tripAgreement}
              </dd>
            </dl>
          </div>
        ) : null}
        {bodyLoading ? (
          <div className="flex list-placeholder items-center justify-center">
            <Loader2 className="animate-spin" />
          </div>
        ) : hasStops || hasServices ? (
          bare ? (
            // The merged layouts' single tab bar (one tab shows as a plain heading). data-snap="sections": the sheet's mid
            // snap measures from below the banners, so five rows show.
            <div
              className="flex min-h-0 flex-1 flex-col gap-1"
              data-snap="sections"
            >
              {bareTabs.length > 1 ? (
                <Tabs
                  loading={
                    bareTab === "stops"
                      ? stopsBadgeLoading
                      : bareTab === "services"
                        ? servicesLoading
                        : false
                  }
                  onChange={selectBareTab}
                  tabs={bareTabs}
                  value={bareTab}
                />
              ) : (
                <Heading
                  loading={
                    bareTab === "services" ? servicesLoading : stopsBadgeLoading
                  }
                >
                  {bareTab === "services" ? "Services" : "Stops"}
                </Heading>
              )}
              {bareTab === "stops" ? (
                <StopTimeline
                  bare={bare}
                  color={routeColor}
                  currentStopId={sweptNextStopId}
                  focusKey={tripId ?? ""}
                  hasTimes={hasTimes}
                  loading={stopsBadgeLoading}
                  onFocus={onFocusStop}
                  stops={timelineStops}
                  textColor={routeTextColor}
                />
              ) : bareTab === "services" ? (
                <ServicesBoard
                  bare={bare}
                  focusKey={shapeId ?? ""}
                  hideAccessibility={!!vehicle}
                  loading={servicesLoading}
                  mainShapeIds={mainShapeIds}
                  recenterOnResize
                  routeMap={routeMap}
                  rows={serviceRows}
                  shapeDetails={shapeDetails}
                  variantShapeIds={serviceShapeIds}
                />
              ) : bareTab === "disruptions" ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2">
                  <Disruptions items={panelDisruptions} routeMap={routeMap} />
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                  <p className="text-xs text-subheading">
                    {specialEventMessage}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <>
              {hasStops && (
                <div
                  className="flex min-h-0 flex-1 flex-col gap-1"
                  ref={stopsSectionRef}
                  style={stopsStyle}
                >
                  <Heading loading={stopsBadgeLoading}>Stops</Heading>
                  <StopTimeline
                    bare={bare}
                    color={routeColor}
                    currentStopId={sweptNextStopId}
                    focusKey={tripId ?? ""}
                    hasTimes={hasTimes}
                    loading={stopsBadgeLoading}
                    onFocus={onFocusStop}
                    stops={timelineStops}
                    textColor={routeTextColor}
                  />
                </div>
              )}
              {hasServices && (
                <>
                  {/* Only when there's something to redistribute. */}
                  {hasStops && servicesResizable && (
                    <Separator
                      onPointerDown={servicesDividerProps.onPointerDown}
                    />
                  )}
                  <div
                    className="flex min-h-0 shrink-0 flex-col gap-1"
                    ref={servicesSectionRef}
                    style={servicesStyle}
                  >
                    <Heading loading={servicesLoading}>Services</Heading>
                    <ServicesBoard
                      bare={bare}
                      focusKey={shapeId ?? ""}
                      hideAccessibility={!!vehicle}
                      loading={servicesLoading}
                      mainShapeIds={mainShapeIds}
                      recenterOnResize={!servicesManual}
                      routeMap={routeMap}
                      rows={serviceRows}
                      shapeDetails={shapeDetails}
                      variantShapeIds={serviceShapeIds}
                    />
                  </div>
                </>
              )}
            </>
          )
        ) : null}
        {/* Desktop keeps Connections as a section; the merged layouts make it, and Disruptions, tabs of the
        departures board. A TramTracker-only stop has no stopId but gets its connections the same way. */}
        {(isStopOnly || ttStopNo) && (stopId || ttStopNo) && !bare && (
          <Connections info={connections ?? null} routeMap={routeMap} />
        )}
        {(isStopOnly || ttStopNo) && (stopId || ttStopNo) && (
          // The board is the resize hook's primary, so the desktop disruptions accordion's cap computes for a stop too;
          // inert on the merged layouts.
          <div className="flex min-h-0 flex-1 flex-col" ref={stopsSectionRef}>
            <DeparturesBoard
              activeTab={
                bare && openAlerts === "disruptions" ? "disruptions" : undefined
              }
              connections={
                // Stations count too — a stop can connect to a station without any resolvable line.
                bare &&
                connectionRoutes(connections ?? null, routeMap).length +
                  connectionStations(connections ?? null).length >
                  0 ? (
                  <Connections
                    bare
                    info={connections ?? null}
                    routeMap={routeMap}
                  />
                ) : undefined
              }
              disruptions={
                bare && panelDisruptions.length > 0 ? (
                  <div
                    className="flex min-h-0 flex-1 flex-col overflow-y-auto"
                    data-snap-list
                  >
                    <Disruptions items={panelDisruptions} routeMap={routeMap} />
                  </div>
                ) : undefined
              }
              mainShapeIds={mainShapeIds}
              onTabChange={(t) =>
                setOpenAlerts(t === "disruptions" ? "disruptions" : null)
              }
              routeMap={routeMap}
              shapeDetails={shapeDetails}
              stopId={stopId ?? ""}
              stopNo={ttStopNo}
            />
          </div>
        )}
      </div>
    </>
  );

  return bare ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{body}</div>
  ) : (
    <Panel
      className={cn(
        "pointer-events-auto flex w-(--panel-width) shrink-0 flex-col overflow-hidden",
        fill && "h-full",
      )}
      flow
    >
      {body}
    </Panel>
  );
});
