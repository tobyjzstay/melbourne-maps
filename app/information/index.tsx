import { StopDeparture } from "@/types/departures";
import { Direction, RouteType, Trip, WheelchairBoarding } from "@/types/gtfs";
import {
  Accessibility,
  Bug,
  Calendar1,
  CalendarCheck,
  CalendarRange,
  CalendarX,
  Clock1,
  ExternalLink,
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
import { Hatch } from "../components/Hatch";
import { Heading } from "../components/Heading";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { InfoChip } from "../components/InfoChip";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { SectionDivider } from "../components/SectionDivider";
import { SegmentTabs } from "../components/SegmentTabs";
import { Summary } from "../components/Summary";
import { COLORS, MAP } from "../constants";
import { getName } from "../filters/format";
import { cn } from "../lib/cn";
import { getFleet } from "../lib/fleet";
import { findTramRun } from "../lib/tram-run";
import { shapeBounds } from "../lib/geo";
import {
  busStopNumber,
  formatStopName,
  isRailReplacementStop,
} from "../lib/stop-name";
import { mergeGroupShapeIds, variantSuffix } from "../lib/variants";
import {
  LiveShapesContext,
  MapContext,
  Selected,
  SelectedContext,
} from "../maps";
import { RouteIcon } from "../route-icon";
import { StopIcon } from "../stop-icon";
import { countActiveDisruptions } from "../lib/disruptions";
import { collectDisruptions, DisruptionsContext } from "../useDisruptions";
import { getFitOffset, getFitPadding } from "../useLayoutMode";
import { setTramPattern } from "../lib/tram-pattern";
import { SheetContext } from "../SheetContext";
import { MapSettingsContext } from "../useMapSettings";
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
  useBlockTrips,
  usePlatformDirections,
  useRunPattern,
  useShapeTrips,
  useStopInfo,
  useTramTrackerRun,
  useTramTrackerStopNos,
  useTripStopDelays,
} from "./hooks";
import { LastUpdated } from "./LastUpdated";
import { ServicesBoard } from "./ServicesBoard";
import { StopTimeline } from "./StopTimeline";
import { LatLng } from "./types";
import { useResizableSecondary } from "./useResizableSecondary";
import { useTimelineStops } from "./useTimelineStops";

// Stable empty overlay so suppressing TramTracker predictions doesn't churn the timeline memo.
const EMPTY_TT_STOPS: { stopId: string; estimated: string }[] = [];
const EMPTY_TT_BY_STOP: Map<string, string> = new Map();

// Debug-chip formatting: ids of a merged variant share a long prefix (e.g. many "3-59-vpt-…" shapes),
// so render them as "<common prefix>: <tail>, <tail>, …" to make the varying tails easy to compare.
// The prefix is trimmed back to the last delimiter so a token is never split mid-run; with no useful
// shared prefix (or a single id) the ids just join with ", ".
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

// The single Focus control in the header. What it focuses is decided in onClick by the selection kind:
//   • a live vehicle → a follow-mode TOGGLE (styled like the filter toggles; `active` dims it when off).
//     While on, the map keeps re-centring on the vehicle as it moves and the timeline follows the current
//     stop (see useVehicleFollow / StopTimeline); a user pan or list-scroll turns it off, pressing re-arms.
//   • a stop (has a position) → one-shot pan to that position.
//   • a trip/route (has a shape) → one-shot fit to the shape's bounds.
// Reads follow state from SelectedContext itself, so it re-renders on toggle — not the whole info panel.
function FocusButton({
  isVehicle,
  hasPosition,
  focusPosition,
  focusShape,
}: {
  isVehicle: boolean;
  hasPosition: boolean;
  focusPosition: () => void;
  focusShape: () => void;
}) {
  const { autoFocus, setAutoFocus, refocus } =
    React.useContext(SelectedContext);
  const onClick = () => {
    if (isVehicle) {
      setAutoFocus((v) => {
        if (!v) refocus(); // turning follow back on re-scrolls the timeline too
        return !v;
      });
    } else if (hasPosition) {
      focusPosition();
    } else {
      focusShape();
    }
  };
  return (
    <IconButton
      label={
        isVehicle
          ? autoFocus
            ? "Following vehicle"
            : "Follow vehicle"
          : "Focus"
      }
      onClick={onClick}
      active={isVehicle ? autoFocus : undefined}
    >
      <Icon icon={Focus} />
    </IconButton>
  );
}

// Memoised on `selected` alone, which only changes on a user action — so the panel body never
// re-renders on a vehicle poll. Everything that must track live vehicle data reads VehicleContext itself
// and re-renders in isolation: the departures/services boards and the "last updated" chip. The
// follow-vehicle button reads only follow state from SelectedContext, so it re-renders on toggle, not
// per poll. See VehicleContext in app/maps.tsx.
export const Information = React.memo(function Information({
  selected,
  bare = false,
}: {
  selected: Selected;
  // See Filters: strips the floating card for the responsive shell (side panel / bottom sheet).
  bare?: boolean;
}) {
  const {
    map,
    routeMap,
    stopMap,
    shapesMap,
    shapeMetaMap,
    tripShapeMap,
    mainShapeIds,
  } = React.useContext(MapContext);
  const { debugMode } = React.useContext(MapSettingsContext);
  const disruptions = React.useContext(DisruptionsContext);
  // Shapes with a live vehicle right now. Reference-stable across position-only polls (see
  // useVehiclePolling), so reading it here only re-renders when a variant gains/loses a vehicle — used
  // to decide whether an unscheduled variant (no static services) still has a live service to show.
  const liveShapeIds = React.useContext(LiveShapesContext);
  const { setSelected, setAutoFocus, refocus } =
    React.useContext(SelectedContext);
  const { stop, trip, vehicle, departure } = selected;

  const { stop_id: _stopId, stop_url } = stop ?? {};
  const { shape_id: _shapeId, trip_id: _tripId } = trip ?? {};
  const { trip: _vehicleTrip, vehicle: _vehicle } = vehicle ?? {};
  const { startDate, startTime } = _vehicleTrip ?? {};
  const startDateTime =
    startDate && startTime ? parseDateTime(startDate, startTime) : null;
  const url = stop_url;
  const stopId = _stopId;
  // The vehicle's trip_id is already corrected upstream in the merged feed (see rematchTripIds) — PTV's
  // mislabelled V/Line trips are rewritten to the real trip there — so everything here keys off it directly.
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
  // Active disruptions for this selection: those informing the selected route and/or stop, deduped (an
  // alert can name both). Route-level alerts show for any route selection; stop-level for a stop.
  const panelDisruptions = collectDisruptions(disruptions, routeId, [
    stopId,
    stop?.parent_station,
  ]);
  // None of them affecting services yet ⇒ the whole list is upcoming: the hatch greys out and says so, and
  // on the merged layouts it isn't drawn at all (the tab still carries the content — see the Hatch block).
  const disruptionsUpcoming =
    panelDisruptions.length > 0 &&
    countActiveDisruptions(panelDisruptions) === 0;
  // Which alert (disruptions / special events) is expanded — at most one at a time. Desktop expands it in
  // place (accordion); the merged layouts select it as a tab. The panel stays mounted across selections
  // (memoised on `selected`), so reset it whenever the selection changes — adjusting state during render
  // (per the selection key) avoids the one-paint flash an effect would leave.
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
    route_color: _route_color,
    route_long_name,
    route_text_color: _route_text_color,
    route_type,
  } = route ?? {};
  const routeColor = _route_color ? `#${_route_color}` : COLORS.unknown.color;
  const routeTextColor = _route_text_color
    ? `#${_route_text_color}`
    : COLORS.white;

  // A representative static trip (the most-served "main" pattern), keyed BOTH by route_id and by
  // "route_id|direction". V/Line (regional) live trip_ids reference a service period absent from the
  // static feed, so getStopTimesForTrip on the live id returns nothing; fall back to this so the stop
  // timeline still populates from the route's stopping pattern.
  //
  // The per-direction key exists because the route-level pick is direction-blind — it's whichever
  // direction happens to run more trips. For a selection that knows its direction but has no trip (a
  // tram identified only by TramTracker, say) that's a coin flip, and landing on the opposite direction
  // is worse than useless: none of the tram's stops appear in it, so the TramTracker overlay finds no
  // anchor and silently leaves the whole wrong-way route rendered as-is.
  const routeRepTrip = React.useMemo(() => {
    const best = new Map<string, { trip: string; score: number }>();
    const consider = (key: string, trip: string, score: number) => {
      const cur = best.get(key);
      if (!cur || score > cur.score) best.set(key, { trip, score });
    };
    if (shapeMetaMap)
      for (const m of shapeMetaMap.values()) {
        if (!m.route_id || !m.trip_id) continue;
        const score = (m.kind === "main" ? 1e6 : 0) + (m.trips ?? 0);
        consider(m.route_id, m.trip_id, score);
        if (m.direction != null)
          consider(`${m.route_id}|${m.direction}`, m.trip_id, score);
      }
    const out = new Map<string, string>();
    for (const [key, v] of best) out.set(key, v.trip);
    return out;
  }, [shapeMetaMap]);

  const selectedMeta = shapeId ? shapeMetaMap?.get(shapeId) : undefined;
  // A bare variant selection (not a live vehicle or a specific departure — those have their own trip).
  const isBareVariant = !!trip && !vehicle && !departure && !stop;
  // The parent-station group of the selected shape (patterns sharing its route+direction+parent-station
  // sequence — trains' platform variants; null for trams/buses, which stay per-pattern).
  const selGroup = selectedMeta?.parentGroup ?? null;

  // For a grouped variant, aggregate across its DISTINCT patterns (pat_trips/pat_days are per-pattern,
  // shared by every reissued shape, so dedupe by pattern): total trips, OR-ed weekday mask, and the
  // widest service validity window (earliest start … latest end). Also note whether it's actually
  // grouped (≥2 patterns) so the timeline can be driven by the stop union.
  let variantTripsTotal = selectedMeta?.trips ?? 0;
  let variantDaysMask = selectedMeta?.days ?? 0;
  let validFrom = selectedMeta?.validFrom ?? null;
  let validTo = selectedMeta?.validTo ?? null;
  let mergedPatternCount = 0;
  if (isBareVariant && selGroup != null && shapeMetaMap) {
    const byPattern = new Map<
      number,
      { trips: number; days: number; from: string | null; to: string | null }
    >();
    for (const m of shapeMetaMap.values()) {
      if (m.parentGroup !== selGroup) continue;
      byPattern.set(m.pattern, {
        trips: m.trips,
        days: m.days,
        from: m.validFrom ?? null,
        to: m.validTo ?? null,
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
  // The period chip: hidden once expired; shows the start date (calendar-check) while upcoming, else the
  // expiry date (calendar-X) while active. The status dot conveys whether it's actually running today.
  const variantPeriod = servicePeriodStatus(validFrom, validTo, melbTodayStr());
  // A merged variant spans ≥2 patterns; its timeline uses the union of the group's stops (below).
  const isMergedVariant = mergedPatternCount >= 2;

  // Variant rollups: trip count + the days it runs — totalled across a merged variant's patterns.
  const variantTrips = !vehicle && variantTripsTotal;
  const variantDays = formatDays(variantDaysMask);

  const {
    accessible: _accessible,
    airConditioned: _airConditioned,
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

  const isTram = route?.route_type === RouteType.Tram;

  // Live run pattern (needs trip_id + service date). Resolved before the header so a
  // V/Line run's destination can supply the headsign when the live trip isn't static.
  // Skipped when it can't pay off, so the panel doesn't stall on a PTV round-trip
  // (which hangs to a ~10s connect timeout whenever PTV is unreachable):
  //  - trams carry no platforms and get estimates from TramTracker, not this pattern;
  //  - a bare route-variant selection isn't a running service — it shows GTFS platforms
  //    (pattern null → the timeline falls back to them), per "variant → GTFS, trip → PTV".
  const wantRunPattern = !isTram && !isBareVariant;
  const { pattern, loading: patternLoading } = useRunPattern(
    wantRunPattern ? tripId : null,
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
  const ttRun = useTramTrackerRun(
    isTram && vehicleId ? vehicleId : null,
    routeId,
  );
  const direction_id =
    trip?.direction_id ?? (vehicleMeta?.direction as Direction);
  // The trip whose static stop_times drive the timeline for a NON-merged selection: an explicit
  // selection, else the route's representative trip. Merged variants use the stop union instead.
  //
  // Prefer the representative trip for the DIRECTION we're going when one is known. A tram reached
  // through TramTracker alone (a departure or a fleet search — no GTFS-R trip to inherit) has no
  // direction of its own, but TramTracker states it, and the route-level rep trip is direction-blind:
  // route 70 resolves to its Docklands-bound pattern, which shares not one stop with a city-bound tram,
  // so the overlay below can't anchor and the entire wrong-way route renders as scheduled.
  const repTripDirection =
    direction_id ?? (ttRun.stops.length > 0 ? (ttRun.up ? 1 : 0) : null);
  const gtfsTripId =
    tripId ??
    (routeId
      ? ((repTripDirection != null
          ? routeRepTrip.get(`${routeId}|${repTripDirection}`)
          : undefined) ?? routeRepTrip.get(routeId))
      : undefined);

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
  // The same run as an ordered list, which additionally makes TramTracker authoritative for the STOP
  // PATTERN, not just the times: it can mark a GTFS stop the tram skips, and add one GTFS is missing.
  // Gated on the same `onSelectedTrip` match — a tram that has moved on to another service must not
  // rewrite this trip's stops — and on the merged-variant case being off, where the timeline is a union
  // of several patterns and a single run says nothing about it. See applyTramTrackerPattern.
  const tramTrackerStops =
    onSelectedTrip && !isMergedVariant ? ttRun.stops : EMPTY_TT_STOPS;
  const tramTrackerSuffix = onSelectedTrip ? ttRun.suffix : "";
  // Live TramTracker special-event flag for the selected tram — only while its run still matches this trip
  // (same gate as the per-stop overlay: a tram that's moved on to another service carries that run's
  // alerts, not this trip's). Drives the "Special Events" accordion.
  const tramTrackerSpecialEvent = onSelectedTrip && ttRun.hasSpecialEvent;
  // The special-event MESSAGE (a run can be flagged with no message). The hatch's count is the number of
  // messages, NOT the flag: 0 → the static "Special Event" category label (no expand, no tab), 1 → the
  // expandable message. So a flagged-but-message-less run reads "Special Event", not "1 special event".
  const specialEventMessage = ttRun.specialEventMessage;
  const specialEventCount =
    tramTrackerSpecialEvent && specialEventMessage ? 1 : 0;

  // FOLLOW-THE-TRAM: a fleet-searched tram is a physical vehicle, not a service, so when it finishes a run
  // and turns onto the next one the panel has to follow it. FleetInformation picks the trip once, from the
  // route + direction TramTracker reported at selection time, and then unmounts — nothing re-derives it. So
  // on the turnaround `onSelectedTrip` goes false (direction mismatch) and every TramTracker overlay
  // switches off at once, leaving the stale opposite-direction GTFS route rendered as scheduled: exactly
  // the "it stopped using TramTracker" failure. Re-derive the trip instead.
  //
  // Scoped to `selected.fleet` — a departure the user picked off a stop board IS a specific service, and
  // for that the overlay should still fall away once the tram moves on.
  const followFleet = !!selected.fleet;
  React.useEffect(() => {
    if (!followFleet || !ttRun.routeNo || onSelectedTrip) return;
    const hit = findTramRun(ttRun.routeNo, ttRun.up, routeMap, shapeMetaMap);
    if (!hit) return;
    const { routeId: nextRouteId, shapeId: nextShapeId, meta } = hit;
    // Already on it (the mismatch was something else) — don't loop.
    if (trip?.trip_id === meta.trip_id) return;
    const directionId = (ttRun.up ? 1 : 0) as Direction;
    setSelected((prev) => ({
      ...prev,
      trip: {
        trip_id: meta.trip_id,
        route_id: nextRouteId as Trip["route_id"],
        shape_id: nextShapeId,
        trip_headsign: meta.headsign,
        direction_id: directionId,
        service_id: "",
      },
      departure: prev.departure
        ? {
            ...prev.departure,
            tripId: meta.trip_id,
            routeId: nextRouteId,
            routeNumber: ttRun.routeNo,
            destination:
              getName(RouteType.Tram, meta.headsign ?? "") || ttRun.routeNo,
            directionId,
            shapeId: nextShapeId,
          }
        : prev.departure,
    }));
  }, [
    followFleet,
    onSelectedTrip,
    ttRun.routeNo,
    ttRun.up,
    routeMap,
    shapeMetaMap,
    trip?.trip_id,
    setSelected,
  ]);

  // A bare-vehicle selection whose trip is absent from the static feed (a mislabelled tram): inject the
  // scheduled variant matched from its live TramTracker stops (see matchVariantByTramRun) as the
  // selection's trip, so the map highlight, stop timeline, variant icon and services all recover from it.
  // Idempotent (skips once `trip` is set); an explicit departure/trip selection is left untouched.
  const vehicleTripAbsent =
    !!_vehicleTrip?.tripId && !tripShapeMap?.has(_vehicleTrip.tripId);
  React.useEffect(() => {
    if (!vehicle || trip || !vehicleTripAbsent || !routeId) return;
    const mt = ttRun.matchedTripId;
    const ms = ttRun.matchedShapeId;
    if (!mt || !ms) return;
    setSelected((s) => ({
      ...s,
      trip: {
        trip_id: mt,
        route_id: routeId as Trip["route_id"],
        shape_id: ms,
        trip_headsign: shapeMetaMap?.get(ms)?.headsign ?? "",
        direction_id: (ttRun.up ? 1 : 0) as Direction,
        service_id: "",
      },
    }));
    // `trip` is read as an "already injected?" guard, deliberately excluded from deps to avoid re-firing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    vehicle,
    vehicleTripAbsent,
    routeId,
    ttRun.matchedTripId,
    ttRun.matchedShapeId,
    ttRun.up,
    setSelected,
  ]);

  // TramTracker StopNo for the selected stop — debug-only.
  const tramTrackerStopNos = useTramTrackerStopNos(stopId);

  // Header: destination (headsign) + route name. Regional live trips carry no static
  // headsign, so fall back to the resolved PTV run's destination.
  const trip_headsign =
    trip?.trip_headsign ??
    vehicleMeta?.headsign ??
    // PTV's run destination is a terminus STOP name (e.g. "Malvern Rd/High St #53") — clean it like
    // any stop name (strips the "#53" tram stop number and "Railway Station"), else getName below leaves
    // the number in place. Keep undefined (not "") so the ?? chain can still fall back to the departure.
    (pattern?.destination ? formatStopName(pattern.destination) : undefined) ??
    departure?.destination;
  const isStopOnly = !!stop && !trip && !vehicle;

  // A bare route/variant selection (a trip picked from the map/filter, no live vehicle, no clicked
  // departure, not a stop): show the shape's upcoming "Services". Clicking one opens that trip (via
  // onSelectDeparture, which sets a `departure`), so this flips off and the trip's timeline takes over.
  const isRouteSelection = !!trip && !vehicle && !departure && !stop;
  // A merged variant's services combine every shape in its group (express + all-stops + reissues).
  const serviceShapeIds =
    isRouteSelection && shapeId
      ? mergeGroupShapeIds(shapeId, shapeMetaMap ?? new Map())
      : undefined;
  // A live vehicle running this variant but with NO static service today (a fully-unscheduled variant):
  // shapeTrips is empty, yet ServicesBoard will inject the live run, so the section must still show.
  const hasLiveOnVariant =
    isRouteSelection && !!serviceShapeIds?.some((id) => liveShapeIds.has(id));
  const { data: shapeTrips, loading: shapeTripsLoading } =
    useShapeTrips(serviceShapeIds);
  // A selected live vehicle shows ITS OWN run chain instead — the trips in the GTFS block its current
  // trip belongs to (that one train's consecutive services across the day, which can span lines), plus
  // the vehicle's current trip when the block doesn't cover it (an unscheduled/added run, or a blockless
  // tram/bus — then the Services section shows just that one service it's running).
  // Keyed on the vehicle's OWN current trip, not a clicked upcoming departure's trip — so the active
  // service always shows (a train's block chain covers both; a blockless tram would otherwise show only
  // whichever single trip was passed). The clicked upcoming departure is appended to serviceRows below.
  // When the vehicle's own trip is absent from the static feed, fall back to `tripId` — which the matched
  // tram variant fills in (see the injection effect above) — so its services still resolve.
  const vehicleBlockTripId =
    _vehicleTrip?.tripId && tripShapeMap?.has(_vehicleTrip.tripId)
      ? _vehicleTrip.tripId
      : tripId;
  const { data: blockTrips, loading: blockTripsLoading } = useBlockTrips(
    vehicle ? vehicleBlockTripId : undefined,
  );
  // Which trip list feeds the Services board: a vehicle's block chain, else the route/variant's trips.
  const serviceTrips = vehicle ? blockTrips : shapeTrips;
  // Whichever source is feeding this selection's Services is still fetching — drives the section spinner.
  const servicesLoading = vehicle ? blockTripsLoading : shapeTripsLoading;
  // Present each upcoming trip as a StopDeparture so the departures-board row + click machinery
  // (icon + destination + time, and onSelectDeparture) is reused verbatim. A block chain's trips carry
  // their own route/shape (per-trip line + variant); a route/variant list shares the selected one.
  const serviceRows: StopDeparture[] = serviceTrips.flatMap((t) => {
    const rid = t.routeId ?? routeId;
    if (!rid) return [];
    const r = routeMap?.get(rid) ?? route;
    return [
      {
        tripId: t.tripId,
        routeId: rid,
        routeType: r?.route_type ?? -1,
        routeNumber: r?.route_short_name ?? "",
        destination: t.destination,
        directionId: t.directionId,
        shapeId: t.shapeId ?? shapeId ?? null,
        scheduled: t.scheduled,
        // A Services row's `scheduled` IS the trip's origin, so its running window is [scheduled, end].
        endScheduled: t.end,
        serviceDate: t.serviceDate,
        estimated: null,
        // A vehicle's current trip that isn't scheduled today → UNSCHEDULED dot (amber), not LIVE.
        unscheduled: t.unscheduled,
      },
    ];
  });
  // A clicked departure on a live vehicle is an upcoming service the vehicle will run that its block /
  // current-trip list doesn't include (a tram has no block chain, so only its active trip is above) —
  // append it so the active AND the clicked upcoming service both show. Dedup against the block rows by
  // trip id, else by route + destination + same-minute time (TramTracker rows carry no trip id).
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
  } = stopInfo ?? {};
  // The passenger stop number: TramTracker's flag number, else the tram "#45" from the GTFS name
  // (stop.designation), else a bus/coach stop's PTV flag "Stop ID". NOT stop_code — it's always a copy
  // of stop_id in this feed. No number available → no chip (no fallback).
  const stopNumber =
    flagStopNo || stop?.designation || (stop ? busStopNumber(stop) : null);

  // Accessibility for the header chip. For a tram, TramTracker's LIVE low-floor flag for the actual
  // vehicle on this run is the true source (reflects a substituted/mixed vehicle correctly); it falls back
  // to the fleet class, then — for a bare stop selection — the stop's own accessibility (TramTracker
  // easyAccess, then GTFS wheelchair_boarding). `?? ` keeps a live `false` (a high-floor tram) winning
  // over the class default. lowFloor is null for non-trams / when the board lookup missed → fleet wins.
  const accessible =
    ttRun.lowFloor ??
    _accessible ??
    easyAccess ??
    stop?.wheelchair_boarding === WheelchairBoarding.Accessible;
  // Air-con: same precedence — the live per-vehicle flag first, else the static fleet class.
  const airConditioned = ttRun.airConditioned ?? _airConditioned;
  const tripDirection =
    direction_id != null ? directionLabels[direction_id] : null;
  // A bare stop selection has no trip, so show the STOP's own travel direction instead — derived from the
  // trips that call there (GTFS carries no direction on a stop, so getPlatformDirections takes the
  // dominant direction_id, null when ambiguous). Works for any mode — rail platforms, trams, buses,
  // coaches — with a single dominant direction; station-level rail (no platform granularity), termini
  // and loops resolve to null and simply show no chip. Rail-replacement bus stops are excluded.
  const wantsStopDirection =
    isStopOnly && !!stop && !isRailReplacementStop(stop);
  const platformDirs = usePlatformDirections(
    wantsStopDirection && stop ? [stop.stop_id] : [],
  );
  const platformDir = stop?.stop_id != null ? platformDirs[stop.stop_id] : null;
  const direction =
    tripDirection ??
    (platformDir != null ? directionLabels[platformDir] : null);

  // Format the destination like the filter/search (getName strips the tram "- Stop Dn" suffix).
  const title =
    (trip_headsign && getName(route_type ?? RouteType.Bus, trip_headsign)) ||
    formatStopName(_name ?? stop?.stop_name) ||
    // A selected vehicle/trip with no resolvable headsign (and no stop name) → "N/A", matching the search row.
    "N/A";
  // For a rail platform, append "Platform X" to the subtitle (title stays the station name). Only
  // Metro platforms carry platform_code in the feed; regional platforms (e.g. Southern Cross) don't.
  // Rail-replacement bus stops carry a bogus platform_code ("Replacement bus") — exclude them.
  const platformText =
    stop?.platform_code && !isRailReplacementStop(stop)
      ? `Platform ${stop.platform_code}`
      : null;
  const subtitle = [route_long_name ?? cityDirection, platformText]
    .filter(Boolean)
    .join(" · ");
  // Route-variant suffix, in priority order: the running TramTracker variant (from
  // the tram's headboard route number), then the shape-derived variant check.
  const selectedKind = shapeId ? shapeMetaMap?.get(shapeId)?.kind : undefined;
  const iconSuffix =
    tramTrackerSuffix ||
    departure?.suffix ||
    // No shape (an absent-trip tram) → default to the variant suffix ("a" for trams), not main: the main
    // route's shape almost always resolves, so an unresolvable run is more likely an off-schedule
    // variant. isMain is false without a shapeId, so variantSuffix yields "a" for trams. Matches the map.
    variantSuffix(
      selectedKind,
      route ? route.route_type : RouteType.Bus,
      !!shapeId && mainShapeIds.has(shapeId),
    );

  // Stop-selection focus target. A live vehicle's target is handled inside FocusButton (follow mode),
  // which reads the moving position from context so the panel needn't re-render each poll to keep it current.
  const latLng = React.useMemo(() => {
    if (!stop) return null;
    return { lat: stop.stop_lat ?? 0, lng: stop.stop_lon ?? 0 };
  }, [stop]);

  // A static (stop/route) selection isn't "followed" like a moving vehicle, so its Focus button is a
  // one-shot: re-centre the map AND re-arm the list auto-scroll (setAutoFocus(true) + refocus), matching
  // the fresh-selection state.
  const focusPosition = React.useCallback(() => {
    if (!map || !latLng) return;
    setAutoFocus(true);
    refocus();
    // flyTo animates pan + zoom together, so it eases in smoothly even from a far
    // zoom (setZoom + panTo snapped the zoom first, then panned in a quick jump).
    map.flyTo({
      center: [latLng.lng, latLng.lat],
      zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.stop),
      offset: getFitOffset(),
    });
  }, [map, latLng, setAutoFocus, refocus]);

  // Fit the whole route shape into view — same result as clicking its line on the map.
  const shapeGeom = shapeId ? shapesMap?.get(shapeId) : undefined;
  const focusShape = React.useCallback(() => {
    if (!map || !shapeGeom) return;
    setAutoFocus(true);
    refocus();
    const bounds = shapeBounds(shapeGeom);
    if (bounds) map.fitBounds(bounds, { padding: getFitPadding() });
  }, [map, shapeGeom, setAutoFocus, refocus]);

  // Tapping a specific stop row navigates to that stop — a deliberate move away from the followed
  // vehicle, so it exits follow mode (the map would otherwise snap back on the next poll). refocus()
  // raises the mobile sheet to mid so the stop is visible (focusNonce is watched by ResponsivePanels);
  // it doesn't re-scroll the list here because autoFocus is now off.
  const onFocusStop = React.useCallback(
    ({ lat, lng }: LatLng) => {
      if (!map) return;
      setAutoFocus(false);
      refocus();
      map.flyTo({
        center: [lng, lat],
        zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.stop),
        offset: getFitOffset(),
      });
    },
    [map, setAutoFocus, refocus],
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
    variantShapeIds: isMergedVariant ? serviceShapeIds : undefined,
    pattern,
    tripStopDelays,
    tramTrackerByStop,
    tramTrackerStops,
    stopMap,
    serviceDate: departure?.serviceDate ?? startDate ?? null,
  });
  // Publish the corrected pattern so the MAP's stop layer matches the timeline (see setTramPattern) —
  // it fetches the trip's stop_times itself and would otherwise keep drawing stops TramTracker says the
  // tram doesn't serve. Only while TramTracker is actually driving the pattern; otherwise clear, so the
  // map falls back to the static stops. Tokened by the tram, which is what the run is keyed on.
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
  // The Stops source badge also spins while TramTracker is still responding for a selected tram — its live
  // source, which timelineLoading doesn't cover (we skip the run pattern for trams). Kept out of
  // timelineLoading itself so the timeline shows the schedule rather than blanking to a full spinner.
  const stopsBadgeLoading = timelineLoading || ttRun.loading;

  // Stops (primary) and Services (secondary) share the panel body with a draggable divider. Stops
  // fills; Services is capped but grows past the cap into space Stops doesn't need, until the user
  // drags the divider (then the split is fixed, and reset on the next selection).
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const stopsSectionRef = React.useRef<HTMLDivElement>(null);
  const servicesSectionRef = React.useRef<HTMLDivElement>(null);
  // Attached to whichever alert accordion is expanded, so the hook can measure it and derive its cap.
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
    // Re-measure when the stops list mounts (loading spinner → <ol>) even if the row count is unchanged,
    // when either list's length changes, and when an alert accordion opens/closes (it shifts the primary
    // section's top — the resizable area starts there).
    `${timelineStops.length}:${serviceRows.length}:${hasLiveOnVariant}:${timelineLoading}:${openAlerts}`,
    // Reset a manual split when the selected variant changes, or when an alert opens/closes (reflows the
    // sections to auto for the space that's now left, re-enabling the boards' recentring).
    `${shapeId}:${openAlerts}`,
    alertsRef,
  );

  // The alert banners sit ABOVE the sections, so when one appears it pushes the list down — and the sheet's
  // mid snap was measured from the list's OLD top, so the list keeps the height it was given and simply
  // shows fewer rows (a disruption banner costs about two of the five). The sheet can't notice on its own:
  // its body box is pinned to the snap height, so the ResizeObserver sees no size change. Nudge it to
  // re-measure whenever the banner set changes, exactly as FilterHeader does for its animated toggle row.
  // The banners resolve at different times — disruptions arrive on their own poll, and a tram's special
  // event only after the TramTracker run fetch — so this can fire well after the panel first paints.
  // Skips the mount run: a fresh selection is already measured as it rises, and re-tracking mid-animation
  // would interrupt it. A no-op off mobile (SheetContext.remeasure only acts there).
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

  // Desktop treats an open alert as a capped, scrolling ACCORDION (`alertsExpand`); the merged layouts
  // select it as a TAB instead (the Hatch is a banner shortcut, no in-place expansion).
  const alertsExpand = !bare;

  // Container props for an alert accordion. Open on desktop: a measured max-height (`alertsMax`) so it
  // grows into the space the sections below don't need but caps and scrolls before squeezing the primary
  // below its floor (flex-1 when there's no split to measure, e.g. a stop selection). Otherwise: on the
  // merged layouts a row cell (flex-1 so two split evenly), on desktop a stacked banner (shrink-0).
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
  // Tapping a Hatch: on desktop toggle the accordion open/closed; on the merged layouts switch to its tab
  // (a section tab, not the Hatch, is how you leave). A merged selection that sticks stays expanded when
  // the layout grows back to desktop.
  const toggleAlert = (variant: "disruptions" | "special-event") =>
    alertsExpand
      ? setOpenAlerts((o) => (o === variant ? null : variant))
      : setOpenAlerts(variant);

  // On mobile, swap the draggable Stops/Services split for tabs.
  const [stopsTab, setStopsTab] = React.useState<"stops" | "services">("stops");

  // A station selection is rendered by StationInformation, a fleet selection by FleetInformation (which
  // hands a located tram back here as a trip/departure — clearing `fleet` — so this then renders it).
  if (selected.station) return null;
  // `fleet` survives the locate handoff as a follow-this-tram marker, so only defer to FleetInformation
  // while it hasn't produced a trip yet.
  if (selected.fleet && !selected.trip) return null;
  if (!Object.values(selected).some(Boolean)) return null;

  // Render the Stops section while its data is still loading too (not only once populated), so the gap
  // between selecting a trip and its stops arriving shows a spinner instead of nothing — StopTimeline
  // spins while empty, then swaps in the stops.
  const hasStops = !!tripId && (timelineStops.length > 0 || stopsBadgeLoading);
  // serviceRows is populated for a route/variant (shapeTrips) or a live vehicle (blockTrips: its block
  // chain, or at least its current trip — incl. trams/buses and unscheduled runs); empty for a
  // stop/departure and a vehicle with no resolvable trip. hasLiveOnVariant covers a fully-unscheduled
  // variant whose only service is a live run ServicesBoard injects (serviceRows still empty). Show it
  // while the trip list is loading too, so the section spins rather than popping in a couple seconds later.
  const hasServices =
    serviceRows.length > 0 || hasLiveOnVariant || servicesLoading;
  // While BOTH stops and services are still empty (nothing to show yet), render a single overall spinner
  // rather than one per section. They're separate requests though, so once either resolves we drop to the
  // per-section layout — the section that's ready shows its content while the other keeps its own spinner.
  const bodyLoading =
    (hasStops || hasServices) &&
    timelineStops.length === 0 &&
    serviceRows.length === 0 &&
    !hasLiveOnVariant;
  // Merged layouts (tablet + mobile sheet, i.e. `bare`) fold the sections AND any non-empty alert into ONE
  // tab bar, in place of the draggable split. The Hatch banners above double as shortcuts to the alert
  // tabs; an empty alert (0 count) renders its banner but is NOT a tab. `openAlerts` (set by a Hatch or an
  // alert tab) wins over the section tab; picking a section clears it.
  type BareTab = "stops" | "services" | "disruptions" | "special-event";
  const bareTabs: { key: BareTab; label: string }[] = [];
  if (hasStops) bareTabs.push({ key: "stops", label: "Stops" });
  if (hasServices) bareTabs.push({ key: "services", label: "Services" });
  if (panelDisruptions.length > 0)
    bareTabs.push({ key: "disruptions", label: "Disruptions" });
  // Only a tab when there's a message to show — a flagged run with no message is a static banner.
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
          {route && <RouteIcon route={route} size="lg" suffix={iconSuffix} />}
          {stop && <StopIcon stop={stop} className="size-6 shrink-0" />}
          <div className="group min-w-0 flex-1">
            <Marquee
              auto
              className="block w-full text-lg md:text-base font-semibold"
            >
              {title}
            </Marquee>
            <Marquee className="block min-h-5 w-full text-sm text-ptv-mid-grey md:min-h-4 md:text-xs">
              {subtitle}
            </Marquee>
          </div>
          <div className="flex gap-1">
            {(vehicle || latLng || (trip && shapeGeom)) && (
              <FocusButton
                isVehicle={!!vehicle}
                hasPosition={!!latLng}
                focusPosition={focusPosition}
                focusShape={focusShape}
              />
            )}
            <IconButton label="Close" onClick={() => setSelected({})}>
              <Icon icon={X} />
            </IconButton>
          </div>
        </div>
        {/* min-h-4 reserves one chip row (size-4 icons): a stop's chips (TramTracker stop no, shelter,
            accessibility) load async, and without this the row grows from 0 → 16px and resizes the sheet
            (the mid height is header + a fixed allowance). */}
        <div className="flex min-h-4 items-center gap-2 text-sm flex-wrap md:text-xs">
          {direction && (
            <InfoChip icon={Milestone} title="Direction">
              {direction}
            </InfoChip>
          )}
          {!!variantTrips && variantTrips > 0 && variantDaysMask !== 0 && (
            <InfoChip icon={Repeat} title="Weekly trips">
              {variantTrips}
            </InfoChip>
          )}
          {variantDays && (
            <InfoChip icon={CalendarRange} title="Trip days">
              {variantDays}
            </InfoChip>
          )}
          {variantPeriod && (
            <InfoChip
              icon={variantPeriod.starting ? CalendarCheck : CalendarX}
              title={variantPeriod.starting ? "Starts" : "Until"}
            >
              {variantPeriod.date}
            </InfoChip>
          )}
          {ids && (
            <InfoChip
              icon={IdCard}
              title={"ID" + (ids.includes(",") ? "s" : "")}
            >
              {ids}
            </InfoChip>
          )}
          {tramTrackerStopNos.length > 0 && (
            <InfoChip icon={IdCard} title="TramTracker StopNo(s)">
              {tramTrackerStopNos.join(", ")}
            </InfoChip>
          )}
          {stopNumber && (
            <InfoChip icon={Hash} title="Number">
              {stopNumber}
            </InfoChip>
          )}
          {units && (
            <InfoChip
              icon={TrainFront}
              title={"Unit" + (units.includes(",") ? "s" : "")}
            >
              {units}
            </InfoChip>
          )}
          {labelName && (
            <InfoChip icon={Shapes} title="Class">
              {labelName}
            </InfoChip>
          )}
          {accessible && <Icon icon={Accessibility} label="Accessible" />}
          {airConditioned && (
            <Icon icon={ThermometerSnowflake} label="Air Conditioned" />
          )}
          {false && startDateTime && (
            <>
              <InfoChip icon={Calendar1} title="Start date">
                {startDateTime?.toLocaleDateString()}
              </InfoChip>
              <InfoChip icon={Clock1} title="Start time">
                {startDateTime?.toLocaleTimeString(undefined, {
                  hour: "numeric",
                  minute: "numeric",
                })}
              </InfoChip>
            </>
          )}
          {vehicle && <LastUpdated vehicle={vehicle} />}
          {(shelter || ytShelter) && <Icon icon={Umbrella} label="Shelter" />}
          {false && (
            <IconButton
              onClick={() => url && window.open(url, "_blank")}
              label="URL"
            >
              <Icon icon={ExternalLink} />
            </IconButton>
          )}

          {process.env.NODE_ENV === "development" && debugMode && (
            <>
              {routeId && (
                <InfoChip icon={Bug} title="Route ID">
                  {routeId}
                </InfoChip>
              )}
              {/* For a merged variant, join every shape in the group and each shape's representative
                  trip (mergeGroupShapeIds) with ", "; otherwise the single selected shape/trip. */}
              {(() => {
                const shapeIds =
                  isRouteSelection && serviceShapeIds?.length
                    ? serviceShapeIds
                    : shapeId
                      ? [shapeId]
                      : [];
                return shapeIds.length ? (
                  <InfoChip icon={Bug} title="Shape ID">
                    {joinIds(shapeIds)}
                  </InfoChip>
                ) : null;
              })()}
              {stopId && (
                <InfoChip icon={Bug} title="Stop ID">
                  {stopId}
                </InfoChip>
              )}
              {(() => {
                const tripIds =
                  isRouteSelection && serviceShapeIds?.length
                    ? serviceShapeIds
                        .map((sid) => shapeMetaMap?.get(sid)?.trip_id)
                        .filter((t): t is string => !!t)
                    : tripId
                      ? [tripId]
                      : [];
                return tripIds.length ? (
                  <InfoChip icon={Bug} title="Trip ID">
                    {joinIds(tripIds)}
                  </InfoChip>
                ) : null;
              })()}
              {vehicleId && (
                <InfoChip icon={Bug} title="Vehicle ID">
                  {vehicleId}
                </InfoChip>
              )}
            </>
          )}
        </div>
        {image && (
          <div className="flex w-fit items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image} alt={label} className="block h-8 select-none" />
          </div>
        )}
      </Summary>
      {/* Sheet peek boundary: the header is the summary shown at the smallest snap. */}
      {bare && <div data-snap="peek" aria-hidden />}
      <div
        ref={bodyRef}
        className="flex min-h-0 flex-1 flex-col gap-2 px-4"
        style={{ paddingBottom: bare ? 0 : "8px" }}
      >
        {/* Disruptions + special-events summary — each banner renders only when there's something (any
            disruptions / a flagged special-events run), labelled with the count. Interactive: an accordion
            on desktop, a tab on the merged layouts. Merged layouts lay them in an even row; desktop uses
            `contents` (transparent) so each is a direct flex-col child of the body and expands in place,
            sharing space with the sections. */}
        <div className={cn(alertsExpand ? "contents" : "flex flex-row gap-2")}>
          {/* The banner is skipped entirely on the merged layouts when nothing is active: an all-upcoming
              list doesn't warrant a banner above the fold on a phone, and the Disruptions tab still
              carries it. Desktop keeps it (greyed) — it's the accordion's only affordance there. */}
          {panelDisruptions.length > 0 && !(bare && disruptionsUpcoming) && (
            <div
              ref={
                openAlerts === "disruptions" && alertsExpand
                  ? alertsRef
                  : undefined
              }
              {...accordionProps("disruptions")}
            >
              <Hatch
                variant="disruption"
                count={panelDisruptions.length}
                upcoming={disruptionsUpcoming}
                chevron={alertsExpand}
                open={openAlerts === "disruptions"}
                onClick={() => toggleAlert("disruptions")}
              />
              {openAlerts === "disruptions" && alertsExpand && (
                <div className="min-h-0 flex-1 overflow-y-auto pt-2">
                  <Disruptions items={panelDisruptions} routeMap={routeMap} />
                </div>
              )}
            </div>
          )}
          {/* Special events is a tram-run flag — render its banner only when set. Its count is the number
              of messages (specialEventCount): 0 → static "Special Event" (no expand/tab), 1 → expandable. */}
          {tramTrackerSpecialEvent && (
            <div
              ref={
                openAlerts === "special-event" && alertsExpand
                  ? alertsRef
                  : undefined
              }
              {...accordionProps("special-event")}
            >
              <Hatch
                variant="special-event"
                count={specialEventCount}
                chevron={alertsExpand}
                open={openAlerts === "special-event"}
                onClick={
                  specialEventCount > 0
                    ? () => toggleAlert("special-event")
                    : undefined
                }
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
        {/* Debug: the raw TramTracker JSON for the selected tram (run response + the stop-board row that
            sourced its live low-floor/air-con). Dev + debug mode only; present only for trams. */}
        {openAlerts === null &&
        process.env.NODE_ENV === "development" &&
        debugMode &&
        ttRun.raw ? (
          <pre className="max-h-48 shrink-0 overflow-auto rounded bg-hover p-2 text-[10px] leading-tight text-ptv-black">
            {JSON.stringify(ttRun.raw, null, 2)}
          </pre>
        ) : null}
        {bodyLoading ? (
          // Nothing ready yet — one overall spinner for the whole stops/services area (see bodyLoading).
          <div className="flex list-placeholder items-center justify-center">
            <Loader2 className="animate-spin" />
          </div>
        ) : hasStops || hasServices ? (
          bare ? (
            // Merged layouts fold the sections + any alert into ONE tab bar (the Hatch banners above are
            // shortcuts to the alert tabs). Same gap-1 wrapper as a single heading + list, so switching
            // tabs never shifts the layout. A single tab shows a plain heading instead of a one-tab bar.
            // data-snap="sections": the sheet's mid snap measures from here (below the Hatch banners) so a
            // full 5 rows show at mid instead of the banners eating into them.
            <div
              data-snap="sections"
              className="flex min-h-0 flex-1 flex-col gap-1"
            >
              {bareTabs.length > 1 ? (
                <SegmentTabs
                  tabs={bareTabs}
                  value={bareTab}
                  onChange={selectBareTab}
                  // Only the two data-backed tabs load; the alert tabs render from data already in hand.
                  loading={
                    bareTab === "stops"
                      ? stopsBadgeLoading
                      : bareTab === "services"
                        ? servicesLoading
                        : false
                  }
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
                  stops={timelineStops}
                  hasTimes={hasTimes}
                  loading={stopsBadgeLoading}
                  focusKey={tripId ?? ""}
                  color={routeColor}
                  textColor={routeTextColor}
                  onFocus={onFocusStop}
                />
              ) : bareTab === "services" ? (
                <ServicesBoard
                  bare={bare}
                  loading={servicesLoading}
                  rows={serviceRows}
                  routeMap={routeMap}
                  shapeMetaMap={shapeMetaMap}
                  mainShapeIds={mainShapeIds}
                  focusKey={shapeId ?? ""}
                  variantShapeIds={serviceShapeIds}
                  recenterOnResize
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
                  ref={stopsSectionRef}
                  className="flex min-h-0 flex-1 flex-col gap-1"
                  style={stopsStyle}
                >
                  <Heading loading={stopsBadgeLoading}>Stops</Heading>
                  <StopTimeline
                    bare={bare}
                    stops={timelineStops}
                    hasTimes={hasTimes}
                    loading={stopsBadgeLoading}
                    focusKey={tripId ?? ""}
                    color={routeColor}
                    textColor={routeTextColor}
                    onFocus={onFocusStop}
                  />
                </div>
              )}
              {hasServices && (
                <>
                  {/* Only render the draggable divider when there's actually something to redistribute;
                    otherwise the body's gap-2 gives a normal gap between the two sections. */}
                  {hasStops && servicesResizable && (
                    <SectionDivider
                      onPointerDown={servicesDividerProps.onPointerDown}
                    />
                  )}
                  <div
                    ref={servicesSectionRef}
                    className="flex min-h-0 shrink-0 flex-col gap-1"
                    style={servicesStyle}
                  >
                    <Heading loading={servicesLoading}>Services</Heading>
                    <ServicesBoard
                      bare={bare}
                      loading={servicesLoading}
                      rows={serviceRows}
                      routeMap={routeMap}
                      shapeMetaMap={shapeMetaMap}
                      mainShapeIds={mainShapeIds}
                      focusKey={shapeId ?? ""}
                      variantShapeIds={serviceShapeIds}
                      recenterOnResize={!servicesManual}
                    />
                  </div>
                </>
              )}
            </>
          )
        ) : null}
        {/* Desktop keeps Connections as its own section; the merged layouts fold it into the departures
            board as a tab (see the `connections` prop below). Disruptions is likewise a board tab there
            when there are any — driven by openAlerts so the Hatch banner above switches to it. */}
        {isStopOnly && stopId && !bare && (
          <Connections info={stopInfo} routeMap={routeMap} />
        )}
        {isStopOnly && stopId && (
          // Wrapped so the resize hook can treat the board as the PRIMARY (stopsSectionRef) — that's what
          // makes the desktop disruptions accordion's cap (alertsMax) compute for a stop, so it grows into
          // spare space but leaves the board its floor (with Connections reserved above), instead of a flat
          // 50/50 flex split. On the merged layouts alertsRef isn't set, so this stays inert (no cap).
          <div ref={stopsSectionRef} className="flex min-h-0 flex-1 flex-col">
            <DeparturesBoard
              stopId={stopId}
              routeMap={routeMap}
              shapeMetaMap={shapeMetaMap}
              mainShapeIds={mainShapeIds}
              connections={
                // Stations count too — a stop can connect to a station without any resolvable line.
                bare &&
                connectionRoutes(stopInfo, routeMap).length +
                  connectionStations(stopInfo).length >
                  0 ? (
                  <Connections info={stopInfo} routeMap={routeMap} bare />
                ) : undefined
              }
              disruptions={
                bare && panelDisruptions.length > 0 ? (
                  <div
                    data-snap-list
                    className="flex min-h-0 flex-1 flex-col overflow-y-auto"
                  >
                    <Disruptions items={panelDisruptions} routeMap={routeMap} />
                  </div>
                ) : undefined
              }
              activeTab={
                bare && openAlerts === "disruptions" ? "disruptions" : undefined
              }
              onTabChange={(t) =>
                setOpenAlerts(t === "disruptions" ? "disruptions" : null)
              }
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
      flow
      className="pointer-events-auto flex w-(--panel-width) shrink-0 flex-col overflow-hidden"
    >
      {body}
    </Panel>
  );
});
