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
  focusPosition: () => void;
  focusShape: () => void;
  hasPosition: boolean;
  isVehicle: boolean;
}) {
  const { autoFocus, setAutoFocus, refocus } = React.useContext(SelectedContext);
  const onClick = () => {
    if (isVehicle) {
      // FOLLOW, AND NOTHING ELSE. This briefly also tilted on a second press, which made it the second
      // control for an angle the compass FAB already owns — two buttons for one camera property, each
      // able to undo the other. Tilting is now that toggle's alone, and a tilted map still looks along
      // the vehicle's direction of travel (see useVehicleFollow) however it got tilted.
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

// Memoised on `selected` alone, which only changes on a user action — so the panel body never
// re-renders on a vehicle poll. Everything that must track live vehicle data reads VehicleContext itself
// and re-renders in isolation: the departures/services boards and the "last updated" chip. The
// follow-vehicle button reads only follow state from SelectedContext, so it re-renders on toggle, not
// per poll. See VehicleContext in app/map/maps.tsx.
export const Information = React.memo(function Information({
  selected,
  bare = false,
  fill = false,
}: {
  // See Filters: strips the floating card for the responsive shell (side panel / bottom sheet).
  bare?: boolean;
  // Stretch to the slot's height instead of sizing to content — for the tablet side panel, which is
  // pinned to both insets. The desktop cards take only the height their content needs.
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
  // Shapes with a live vehicle right now. Reference-stable across position-only polls (see
  // useVehicles), so reading it here only re-renders when a variant gains/loses a vehicle — used
  // to decide whether an unscheduled variant (no static services) still has a live service to show.
  const liveShapeIds = React.useContext(LiveShapesContext);
  /** The same, for trams only TramTracker can see — layovers already excluded. See trackerShapeIds. */
  const trackerShapeIds = React.useContext(TrackerShapesContext);
  // Fleet numbers the sweep placed rather than the feed — tells a sweep-sourced vehicle from a reported
  // one, which is what the debug trip-provenance rows below turn on.
  const approximateIds = React.useContext(ApproximateVehiclesContext);
  const { setSelected, setAutoFocus, refocus } =
    React.useContext(SelectedContext);
  // Subscribe only. ONE read is left on it — `laterRuns` below, which needs the selected tram's
  // `upcoming`. That arrives because `sweptTram` further down asks for this tram's detail, and both
  // read the same shared store; this call starts no sweep of its own.
  const sweptShapes = useLiveTrams(false);
  const { stop, trip, vehicle, departure } = selected;

  const { id: _stopId } = stop ?? {};
  const { shape_id: _shapeId, trip_id: _tripId } = trip ?? {};
  const { trip: _vehicleTrip, vehicle: _vehicle } = vehicle ?? {};
  const { startDate, startTime } = _vehicleTrip ?? {};
  const startDateTime =
    startDate && startTime ? parseDateTime(startDate, startTime) : null;
  const stopId = _stopId;
  // The TramTracker StopNo behind this selection, where there is one. Two ways to have one: a stop
  // picked off the debug overlay, which has no `stop` at all and answers only to its StopNo; or a
  // TramTracker-ONLY stop, which IS an ordinary stop now (`tt:1297`) but has no GTFS schedule — so its
  // upcoming services still have to be asked for by StopNo. The id carries it.
  const ttStopNo =
    selected.ttStop?.stopNo ??
    (stopId?.startsWith(TT_STOP_PREFIX)
      ? Number(stopId.slice(TT_STOP_PREFIX.length))
      : undefined);
  // The vehicle's trip_id is already corrected upstream in the merged feed (see rematchTripIds) — PTV's
  // mislabelled V/Line trips are rewritten to the real trip there — so everything here keys off it directly.
  const tripId = _tripId || _vehicleTrip?.tripId;
  // A TramTracker departure with no live marker still carries the physical tram number,
  // which drives the fleet lookup (class/accessibility/image/id) just like a live vehicle id.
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
  // The disruptions for this selection: those informing the selected route and/or stop (an alert can
  // name both). Route-level alerts show for any route selection; stop-level for a stop.
  //
  // FETCHED WHEN THE PANEL OPENS. This used to be a lookup into the whole network's alerts, which
  // every client polled whether or not anything was open — 211 KB of text to render this one banner.
  // The parent station goes in beside the platform because rail alerts name the station.
  const panelDisruptions = useSelectionDisruptions(routeId, [
    stopId,
    stop?.parentStation,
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
    color: _route_color,
    longName,
    textColor: _route_text_color,
    type,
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
  // The window belongs to the PATTERN, and every reissued shape sharing one has the same answer — it
  // used to arrive as its own whole-network map and now rides on the shape (see ShapeDetail.validity).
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
  const ttRun = useTramTrackerRun(isTram && vehicleId ? vehicleId : null);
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
  // Same rule as ttRunDirection below, which is declared after this: a direction is evidence only when
  // the run has stops AND TramTracker stated one.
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
  // The timeline is standing in a REPRESENTATIVE trip for the route, because nothing identified the one
  // this vehicle is actually running. That pattern is worth drawing — it's the route it's on — but it is
  // not this vehicle's schedule, and must never be timed. See the serviceDate passed to useTimelineStops.
  const usingRepTrip = !tripId && gtfsTripId != null;
  // The shape the TRIP runs, from whichever source knows it: the selected trip states its own, and the
  // live trip→shape index covers a vehicle's. Null when neither does — which is not the same as a
  // mismatch (see patternShapeId).
  const tripShape =
    _shapeId ?? (gtfsTripId ? tripShapeMap?.get(gtfsTripId) : undefined) ?? null;
  // A VARIANT selection: a route variant was picked — from the filter panel's variant list, or by
  // clicking the line or its code label on the map — and nothing identifies a journey. There is no
  // vehicle running it and no departure was chosen, so what the user asked for is the route's stopping
  // pattern, not one dated run of it.
  //
  // It has to be said explicitly, because the variant's representative trip_id is a real trip and so
  // `usingRepTrip` above is false. Whether that trip then found a date was pure luck: Pakenham's
  // representative is one of 813 trips and matched nothing, so its rows stayed blank, while The
  // Overland runs twice a week and its one trip matched — printing Adelaide 07:25 through Southern Cross
  // 18:50, with the timeline marking Murray Bridge, for a variant nobody had asked the timetable of.
  const variantOnly = !!trip && !vehicle && !departure;

  // GetNextPredictedArrivalTimeAtStopsForTramNo follows the physical tram, so once it finishes
  // this run and moves to its next (e.g. the return service), its predictions belong to a
  // different trip and would leak a future arrival onto this trip's shared stops. TramTracker
  // reports the tram's CURRENT route + direction (Up maps 1:1 to GTFS direction_id: false↔0,
  // true↔1), so only overlay while both still match the selected trip. This reads the tram
  // directly, so it holds even when the GTFS-R feed lags on the trip_id. Suppress only on a
  // positive mismatch — missing route/direction data leaves the overlay on.
  // `up` is only evidence when TramTracker actually STATED a direction, which is why it is nullable (see
  // TramTrackerRun.up). It used to be a plain boolean, so a tram nothing could place came back `up:
  // false` — unknown, reading as "down". Two trams show what that cost:
  //
  //  · 6063, running its 22:23 Toorak trip (direction_id 1) with an empty run behind it. Handled at the
  //    time by ignoring `up` on a run with no stops, which is the `ttRunHasStops` test below.
  //  · 2075, which has eight stops AND an unknown direction — the sighting that found it was at a stop
  //    serving both ways. So the stops test did not save it: the panel judged a direction-1 trip against
  //    "down", dropped every TramTracker estimate, and the follow effect below re-anchored it onto a
  //    direction-0 representative trip with no service date, leaving the stop list untimed.
  //
  // Hence both guards. Suppress only on a positive mismatch — a direction never stated cannot be one.
  const ttRunHasStops = ttRun.stops.length > 0;
  const ttRunDirection = ttRunUp;
  // ...and it must not be one of this tram's OWN LATER RUNS. Route and direction can't tell those apart
  // from the current one — a tram's next run is usually the same route in the opposite direction, and its
  // run after that is the same route in the same direction — so clicking one of its upcoming services
  // painted the run happening now across that trip's timeline. Tram 3009's 03:14 Port Melbourne service
  // read "04:06" struck through with a live "02:04" beside it, an estimate from the run it was on two
  // hours earlier, and the current-stop highlight landed there: a service that hadn't started looked
  // half-completed.
  //
  // Tested against the sweep's OWN list of this tram's later runs rather than by comparing the shown trip
  // with the tram's current one. That comparison looks stronger and is worse: the trip this panel shows
  // comes from the GTFS-R entry, which for a tram the feed has stopped updating is minutes out of date —
  // tram 170, fix 18 minutes old, carried the trip it was on then while the sweep had since matched its
  // current one, and an identity test threw away every estimate and scheduled time it had. `upcoming` is
  // the sweep's positive statement that a trip is a run this tram has NOT started, which is exactly the
  // claim being guarded against, and it cannot misfire on a stale feed entry.
  //
  // Read off the same store as `sweptShapeId` above, since `sweptTram` is not declared until later.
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
  // The tram's run as an ordered list, which makes TramTracker authoritative for the STOP
  // PATTERN, not just the times: it can mark a GTFS stop the tram skips, and add one GTFS is missing.
  // Gated on the same `onSelectedTrip` match — a tram that has moved on to another service must not
  // rewrite this trip's stops — and on the merged-variant case being off, where the timeline is a union
  // of several patterns and a single run says nothing about it. See applyTramTrackerPattern.
  //
  // This is the half of the run still AHEAD of the tram; the stops behind it are merged in below, once
  // the sweep's accumulated estimates are in scope.
  const tramTrackerRunStops =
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
  // Scoped to a PHYSICAL-VEHICLE selection: a fleet search, or a marker clicked on the map. Both mean
  // "this tram", so the panel follows the tram. A departure picked off a stop board IS a specific
  // service, and for that the overlay should still fall away once the tram moves on.
  //
  // The map marker already resolves a headboard/feed disagreement in TramTracker's favour, redrawing
  // itself as the route the boards say the tram is running. Without the same rule here, clicking that
  // marker opened a panel still describing the feed's route — the marker saying "1d" over a panel saying
  // "6" (tram 2122). Following re-derives the trip from TramTracker's route and direction, so the two
  // agree and the timeline describes the run the tram is actually on.
  const followFleet =
    !!selected.fleet || (!!selected.vehicle && !selected.departure);
  React.useEffect(() => {
    // Needs a real run to follow, and a direction TramTracker actually stated: `ttRun.up` is what picks
    // the direction here, so re-anchoring on an unstated one moves the panel to a trip on no evidence
    // at all (see ttRunDirection above).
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

  // A bare-vehicle selection whose trip is absent from the static feed (a mislabelled tram): inject the
  // scheduled variant matched from its live TramTracker stops (see matchVariantByTramRun) as the
  // selection's trip, so the map highlight, stop timeline, variant icon and services all recover from it.
  // Idempotent (skips once `trip` is set); an explicit departure/trip selection is left untouched.
  // A vehicle with no USABLE static trip. Two ways to get there: the feed named a trip that isn't in the
  // static data (a mislabelled tram), or it named none at all — which is every tram located through the
  // TramTracker sweep, whose synthetic position carries only a route.
  //
  // The second case used to fall through this guard, so the variant matched from its live stops was
  // computed and then discarded: no trip meant no shape on the map, no stop timeline and no services.
  const vehicleTripAbsent =
    !!vehicle &&
    (!_vehicleTrip?.tripId || !tripShapeMap?.has(_vehicleTrip.tripId));
  // A tram's SHAPE and TRIP can legitimately describe different patterns: when the variant match falls
  // back to the catalogue, the shape is the one the tram is driving while the trip is only borrowed from
  // today's timetable for its times (see matchVariantByTramRun). Everything downstream derives the shape
  // from the trip, so it drew the trip's pattern instead — a 6a short working to Holmes St rendered as
  // the full route 6 to Moreland Station. Injecting the trip carries the right shape_id explicitly.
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

  // TramTracker StopNo for the selected stop — debug-only.
  // The StopNo(s) behind this stop. A TramTracker-only stop IS its StopNo, so there is nothing to look
  // up — it is already the identifier the selection carries.
  const bridgedStopNos = useTramTrackerStopNos(stopId);
  const tramTrackerStopNos = ttStopNo != null ? [ttStopNo] : bridgedStopNos;

  // Header: destination (headsign) + route name. Regional live trips carry no static
  // headsign, so fall back to the resolved PTV run's destination.
  // A tram's own headboard destination, from TramTracker — the only thing that names where a tram
  // located through the sweep is going, since it has no GTFS trip to take a headsign from. Gated on the
  // run still matching this trip, like every other TramTracker overlay: a tram that has moved on to its
  // next service would otherwise retitle the trip you're looking at.
  //
  // Two sources, same underlying field. The per-tram run reads it off the board at the tram's next stop,
  // so it goes null exactly when the tram has no upcoming stops — which is when a panel most obviously
  // reads "N/A". The network sweep saw the same board row when it found the tram, so it still has the
  // destination then. Enabled only for a selected tram; the map usually has this sweep running already,
  // in which case the store is shared and this costs nothing.
  //
  // The fleet number is passed as `detail` as well as gating the poll: per-stop predictions are left
  // out of the sweep for every tram but the one a panel is open on (see the route), and the timeline
  // below is the surface they exist for.
  const sweptTram = useLiveTrams(
    isTram && !!vehicleId,
    isTram ? vehicleId : null,
  ).byFleet.get(vehicleId ?? "");
  // Per-stop TramTracker estimates for the timeline: the tram's live run when it's currently on this
  // trip, else nothing. (We deliberately don't splice in the board's own boarding-stop estimate: for a
  // dummy the trip is a representative pattern, so that stop can map to the wrong occurrence — e.g. a
  // terminus vs origin on an out-and-back route — and the frozen estimate goes stale, mixing up times.)
  //
  // Two sources, and they cover different halves of the run. The run endpoint describes the tram itself
  // but only FORWARDS — it returns the stops still ahead, so the moment a tram passes a stop that stop's
  // prediction is gone. The sweep's estimates accumulate over the run instead (see TramSighting.estimates)
  // and so keep the last thing TramTracker said about a stop after the tram has been, which is the only
  // record of it that survives. It also stands in wholesale for the City Circle, whose trams the run
  // endpoint refuses to describe at all.
  //
  // So they're MERGED, not chosen between: the accumulated history underneath, the live run on top where
  // it has something to say. Choosing meant a selected tram showed TramTracker times ahead of itself and
  // bare schedule behind — 26 of tram 131's 59 rows.
  //
  // Still not fed to the stop-pattern override below: that decides which stops the tram SERVES, and these
  // are the stops TramTracker happened to mention.
  const sweptByStop = React.useMemo(() => {
    const out = new Map<string, string>();
    for (const estimate of sweptTram?.estimates ?? [])
      out.set(estimate.stopId, estimate.estimated);
    return out;
  }, [sweptTram]);
  // The stop the MARKER is heading for, bridged to a GTFS stop id, so the timeline's current stop is the
  // same stop rather than a second opinion derived from the estimates (see StopTimeline's currentStopId).
  //
  // Gated on the run being THIS trip, like the estimates below. The tram's next stop is only this
  // timeline's current stop while the tram is on this timeline's trip — and a later run of the same tram
  // calls at the same stops, so without the gate the highlight landed inside a service that had not
  // started: tram 3009's 03:14 Port Melbourne timeline marked Graham St & Station St as current because
  // that is where the tram was at 02:04, on the run before it. With it null, StopTimeline falls back to
  // its own time-based rule, which finds nothing current in a trip whose stops are all still ahead.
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
  // The run's stop list, BOTH halves of it. The run endpoint only looks forward, so on its own it made
  // the timeline claim the tram serves precisely the stops it has left — everything behind it came from
  // the scheduled pattern instead, which on a short working is the wrong route entirely. The sweep's
  // accumulated estimates are the record of where it has BEEN (the last thing TramTracker said about each
  // stop, kept after the tram passed it), so a stop we have an estimate for is rendered whichever half of
  // the run it's in.
  //
  // Order: the stops behind by the time TramTracker last gave them, then the live run in its own stated
  // order. The live half wins on a stop in both, being the fresher word. With no run at all — the City
  // Circle, whose trams the per-tram endpoint won't describe — the accumulated list stands alone.
  // The stop list is TramTracker's only when TramTracker DESCRIBES the run — when it publishes a
  // NextPredictedStopsDetails array for the tram. Without one, the stops we hold are the few whose boards
  // happened to catch it: a sample of the run, not an account of it, and cutting the timeline down to a
  // sample is worse than showing the timetable. Those trams get the scheduled pattern instead, with
  // TramTracker's times still overlaid — the times come through tramTrackerByStop, which this doesn't
  // touch.
  //
  // W8s are the permanent case: the per-tram endpoint returns nothing for one at all, verified on 959,
  // 983 and 1010, which left 959 ending at New Quay Prom one stop short of Waterfront City and 1010
  // starting a lap drawn as a three-stop stub of a twenty-seven-stop loop. But it isn't only them, which
  // is why this asks about the PLAN rather than the class: route 30's tram 247 is an A1 with no plan and
  // four board sightings, and the strict rule cut its timeline to those four rows.
  // ...and "has stops" is NOT "has a run". The run endpoint answers from the sweep, whose accumulated
  // estimates are the whole run only while TramTracker's per-tram endpoint can be called: without it
  // they are the stops whose boards happened to catch the tram, and cutting a 69-stop journey down to
  // those 17 is what this guard exists to prevent. So it asks the run itself, which now says.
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
  // Whether that list begins at the run's FIRST stop or merely where we picked the tram up — the sweep
  // knows, because it watched the run change (see TramSighting.runStartKnown). When it did, the timeline
  // ends the run at TramTracker's first named stop as well as its last; when it didn't, the scheduled
  // pattern still supplies the leg behind the tram, so the stop list covers the same ground as the line
  // the map draws.
  const tramTrackerFromStart = onSelectedTrip && !!sweptTram?.runStartKnown;
  const tramTrackerDestination = onSelectedTrip
    ? (ttRun.destination ?? sweptTram?.destination ?? null)
    : // The run doesn't match the trip the feed named — which on route 30 it never will, the feed tagging
      // those trams with the reverse leg. For a selected VEHICLE that is no reason to drop what the boards
      // say about the tram: this line names where THIS TRAM is going, and the alternative was a header
      // reading "N/A" beside a marker whose headboard the map was already drawing. Boards only here, not
      // the run endpoint, for the same reason as the variant letter above.
      //
      // A trip/departure selection keeps the gate, unchanged: there the question is what THAT service is
      // titled, and a tram that has moved on to another run must not retitle it.
      vehicle && !departure
      ? (sweptTram?.destination ?? null)
      : null;
  const trip_headsign =
    // FIRST for a tram, because it's the only OBSERVED destination here: the trip below is often a
    // representative pattern picked for the route+direction (see findTramRun), so its headsign is where
    // that PATTERN ends, not where this tram is going. A tram short-working to Arts Precinct on a route
    // 72 pattern booked through to Melbourne University titled itself "Melbourne University" while its
    // own stop timeline ended at Arts Precinct. Already gated on the run still matching this trip.
    tramTrackerDestination ??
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
  // Every shape in the selection's merged variant (express + all-stops + reissues) — the same fan-out the
  // map draws, so the debug chips name the whole variant a selected vehicle belongs to rather than the
  // single shape it happens to be running.
  const groupShapeIds =
    shapeId && fansOutToVariant({ trip, vehicle, departure })
      ? mergeGroupShapeIds(shapeId, shapeDetails ?? new Map())
      : shapeId
        ? [shapeId]
        : [];
  // ...and of those, the ones that are actually a LINE on the map: the group is mostly the same path
  // reissued under a new shape_id per service period, and the debug chip named every one of them. Route
  // 96's outbound group is six ids over one geometry, so selecting tram 6019 listed six shapes for the
  // single line under it. See drawnShapeIds, which keeps the selection's own id for its own path and
  // still names both halves of a genuine merge (route 59's express beside its all-stops twin).
  const renderedShapeIds = drawnShapeIds(
    groupShapeIds,
    shapeDetails ?? new Map(),
    shapeId,
  );
  // A merged variant's services combine every shape in its group. Only for a bare route/variant selection
  // — a selected vehicle shows its own run chain instead (see vehicleBlockTripId below).
  //
  // ONE ID PER DISTINCT PATTERN, not every shape. The endpoint expands each id it is given to every
  // shape sharing its (route, direction, pattern), so the reissues — which are the bulk of a group, the
  // identical path under a new shape_id each service period — all resolve to the same answer. Route
  // 57's group is four ids over one pattern and one geometry: asking for all four returned the same 77
  // trips as asking for one. What a genuine merge adds is a SECOND pattern (route 59's express beside
  // its all-stops twin), and that is what this keeps.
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
  // A live vehicle running this variant but with NO static service today (a fully-unscheduled variant):
  // shapeTrips is empty, yet ServicesBoard will inject the live run, so the section must still show.
  //
  // BOTH evidence sets, the same pair the variant's own status dot is built from (see app/lib/status.ts).
  // Testing only the GTFS-R one meant a variant whose live service TramTracker alone could see lit an
  // unscheduled dot in the filter and then opened with no Services section at all — route 67a to
  // Melbourne University at 20:01 on 11/09, whose trams the tram feed was not carrying.
  const hasLiveOnVariant =
    isRouteSelection &&
    !!serviceShapeIds?.some(
      (id) => liveShapeIds.has(id) || trackerShapeIds.has(id),
    );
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
  const { data: vehicleServices, loading: vehicleServicesLoading } =
    useVehicleServices(vehicle ? vehicleBlockTripId : undefined);
  // The running trip's own origin, for the current-run Services row below. Resolved unconditionally
  // rather than only when that row is needed: whether it is needed depends on `serviceTrips`, which is
  // computed further down, and a hook can't wait for that.
  const currentRunOrigin = useTripOrigin(
    isTram ? (sweptTram?.tripId ?? null) : null,
  );
  // Which trip list feeds the Services board: a vehicle's own services, else the route/variant's trips.
  const serviceTrips = vehicle ? vehicleServices : shapeTrips;
  // Whichever source is feeding this selection's Services is still fetching — drives the section spinner.
  const servicesLoading = vehicle ? vehicleServicesLoading : shapeTripsLoading;
  // Present each upcoming trip as a StopDeparture so the departures-board row + click machinery
  // (icon + destination + time, and onSelectDeparture) is reused verbatim. A block chain's trips carry
  // their own route/shape (per-trip line + variant); a route/variant list shares the selected one.
  // Which trip the selected vehicle is on RIGHT NOW, so a block row for it can be told apart from the
  // rest of its chain. Null when the run is unidentified — a tram whose live pattern matched no GTFS
  // trip — in which case no row is its current one, which is the honest answer.
  const runningTripId = _vehicleTrip?.tripId ?? sweptTram?.tripId ?? null;
  const serviceRows: StopDeparture[] = serviceTrips.flatMap((t) => {
    const rid = t.routeId ?? routeId;
    // No scheduled origin means no row: a Services row IS a scheduled departure time.
    if (!rid || !t.scheduled) return [];
    const r = routeMap?.get(rid) ?? route;
    return [
      {
        // Every trip in a block chain is run by THIS vehicle, so each row names it: clicking one then
        // keeps following the vehicle instead of dropping to a bare scheduled trip (the panel gates its
        // whole fleet block on a vehicle id). Rows other than the running one are flagged `future` so
        // only that one reads LIVE — the vehicle is live, just not on those trips yet.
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
        // The stop that origin time belongs to, so the board can pair it with a live estimate for the
        // same stop — see ServicesBoard.
        originStopId: t.originStopId ?? null,
        serviceDate: t.serviceDate,
        estimated: null,
        // A vehicle's current trip that isn't scheduled today → UNSCHEDULED dot (amber), not LIVE.
        unscheduled: t.unscheduled,
      },
    ];
  });
  // The tram's LATER runs, from the sweep. A tram has no GTFS block chain, so the block lookup above
  // yields only the run it's on now — but a scheduled departure on a stop board carries a VehicleNo, so
  // the sweep can see a tram named for a run it hasn't started (57% of trams had one; some change route
  // between them). Those are real upcoming services and belong on this board.
  //
  // Rendered without a trip or shape: the sweep knows the route, destination and start, not which GTFS
  // trip it will be. `estimated` carries the time too, so the row shows a live countdown rather than
  // reading as a schedule we've verified.
  //
  // Gated on the sweep having the tram, NOT on it having later runs: the current-run correction below is
  // the only thing that puts TramTracker's headboard on the active service row, and a tram with nothing
  // queued behind it needs that just as much. While this required `upcoming.length`, a 6a to Holmes &
  // Moreland Rds with no next run rendered as its GTFS trip says — "6", "Moreland" — beside a map marker
  // and a panel header both reading 6a.
  if (isTram && sweptTram) {
    const tramRouteByCode = new Map<string, Route>();
    if (routeMap)
      for (const candidate of routeMap.values())
        if (candidate.type === RouteType.Tram) {
          const code = getRouteCode(candidate);
          if (code) tramRouteByCode.set(code, candidate);
        }
    // The tram's CURRENT run, listed alongside its later ones. Without this the current service vanishes
    // as soon as a later one is selected: the block lookup keys off the SELECTED trip, so selecting a
    // future run replaces the current row with itself. The vehicle's own chain shouldn't change shape
    // depending on which link of it you're looking at.
    const current = sweptTram.tripId ? sweptTram : null;
    const currentRoute = current
      ? tramRouteByCode.get(current.routeNo)
      : undefined;
    // TramTracker is authoritative for what a tram is DISPLAYING — its headboard states the destination
    // and the running variant, which is what a rider sees and what the search list and map marker already
    // show. The row for the run it's on carries the GTFS headsign and a shape-derived suffix instead, so
    // where both exist, overwrite rather than skip: otherwise the same tram reads one way in search
    // ("West Coburg - Bus around works", 58a) and another in its own Services list ("West Coburg", 58).
    //
    // Located by the trip the VEHICLE is on — the sweep's own match if it has one, else the feed's — and
    // NOT by the sweep having identified a trip. A tram the sweep couldn't match still has a GTFS-R trip
    // whose block row is sitting right there, and that row is exactly the one whose headboard is wrong
    // (tram 2065: sweep said "58a → West Coburg - Bus around works", the row said "58 → Toorak").
    const existing = runningTripId
      ? serviceRows.find((row) => row.tripId === runningTripId)
      : undefined;
    // Only while the headboard is about the row's own route. The two disagree on a tram the feed still
    // has on the run it just finished, and taking the badge from the row's route_id and the variant from
    // the headboard invents a route: tram 5002, feed-tagged 6 and headboarded "1d", would read "6d".
    const existingRoute = existing
      ? routeMap?.get(existing.routeId)
      : undefined;
    // ...and only while the headboard is about THIS run. Near the end of a trip TramTracker has already
    // flipped it to the next one (see headboardNamesNextRun), and copying it here gave the run in
    // progress the next run's destination — so it read as a duplicate of the genuine later row below
    // it: tram 2076 at Melbourne University listed "67 Carnegie" twice. Then the row keeps its own
    // trip's headsign and the suffix its shape implies, and the headboard goes on the next run's row,
    // where it belongs.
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
      // Naming the vehicle is what lets the row read LIVE — it IS the run this tram is on.
      existing.vehicleNo = sweptTram.vehicleNo;
      existing.vehicleRef = String(sweptTram.vehicleNo);
    } else if (
      !existing &&
      current &&
      currentRoute &&
      (currentRunOrigin?.scheduled || current.predicted)
    ) {
      // The run's ORIGIN, so this row states the same quantity as the block/variant row for the same
      // service — which is the whole point of it existing.
      //
      // It used to state `current.predicted`, and that is the tram's NEXT stop, not its start (see
      // TramSighting.predicted). The two rows are alternatives, never both: this one only appears when
      // the running trip has fallen out of serviceTrips, and that happens the moment a LATER run is
      // selected, because those lists key off the selected trip. So selecting the next service silently
      // swapped one number for the other. Tram 6063 read 17:24 — its trip's origin, from the block row —
      // and then 17:40, its arrival at St Vincent's Plaza, from this row, for the same service.
      //
      // `estimated` is dropped once the origin resolves, again to match the other row: a Services row
      // shows the trip's scheduled start, and carrying an estimate here made this one render a live
      // countdown against a stop that isn't the run's start. Until it resolves, the next-stop prediction
      // is still better than an empty row, so it stands in and reads as live.
      serviceRows.push({
        tripId: current.tripId ?? "",
        routeId: currentRoute.id,
        routeType: RouteType.Tram,
        routeNumber: current.routeNo,
        // The trip's own headsign once the headboard has moved on to the next run (see above); until the
        // origin resolves there is nothing better than the headboard.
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
        // No origin resolves when the tram has no matched trip — the sweep found nothing scheduled that
        // fitted and kept only the pattern (see the representative fallback in tram-sweep). The run is
        // real and live, so the row belongs here, but there is no scheduled start to state: the time
        // standing in for one is the tram's NEXT STOP. Flagged so the board prints no scheduled column
        // for it, leaving the live estimate as the only time, and so the dot reads UNSCHEDULED —
        // a tracked vehicle on nothing the timetable knows, which is exactly what it is.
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
      // Anything the block/current-trip rows already cover: matched on TRIP ID first, then on route +
      // destination + minute. Trip id matters because the two sources name the same run differently —
      // the sweep carries TramTracker's headboard destination ("Federation Square") and the block row
      // the GTFS headsign ("Flinders Street Station - Stop 13"), so a destination comparison alone let
      // one service list twice. The name comparison stays as the fallback for a run the sweep couldn't
      // resolve to a trip; both sides are compared in the CLEANED form, since rows store the getName'd
      // destination and matching that against TramTracker's raw string never fired.
      const nextDestination = getName(RouteType.Tram, next.destination);
      const existingNext = next.tripId
        ? serviceRows.find((row) => row.tripId === next.tripId)
        : serviceRows.find(
            (row) =>
              row.routeNumber === next.routeNo &&
              row.destination === nextDestination &&
              row.scheduled.slice(0, 16) === next.at.slice(0, 16),
          );
      // Overwrite in place rather than skip, exactly as the current run does above: TramTracker is
      // authoritative for what the tram will DISPLAY, so the row reads the way its headboard will.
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
        // The sweep resolves each later run to a real trip (stop + time + route), so clicking the row
        // opens that trip's scheduled timeline. Empty when nothing scheduled fit — the row still shows,
        // it just isn't selectable, which is better than pointing it at a guess.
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
        // The vehicle is named so a click keeps following it, but flagged `future` so the row doesn't
        // read as LIVE — the tram is live, just not on this run yet.
        vehicleNo: sweptTram.vehicleNo,
        vehicleRef: String(sweptTram.vehicleNo),
        future: true,
        // The non-numeric tail of the headboard is the variant it will run ("3a" → "a").
        suffix: next.headBoardRouteNo.replace(/^\d+/, ""),
      });
    }
  }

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
  // Chronological, soonest first. The rows arrive in construction order — the block chain, then the
  // vehicle's active run, then its later runs, then a clicked departure appended last — which is not time
  // order and visibly wasn't: tram 1010 listed its 13:27 upcoming above the 13:10 row appended after it.
  //
  // Sorted on the estimate where there is one, since that is the time the row DISPLAYS; falling back to
  // the schedule keeps a row with no estimate in the right place rather than at one end.
  serviceRows.sort((a, b) =>
    (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled),
  );
  // EVERYTHING about the selected stop, in one request: the fields /api/stops holds back from the list
  // payload (direction, the PTV url) plus TramTracker's record of it and its resolved connections. The
  // panel used to make two calls for this — one for the direction, one for the TramTracker half.
  const stopDetail = useStopDetail(stop?.id ?? null);
  // TramTracker detail for a bare stop selection — its attribute chips render in the metadata row
  // below, and its connections feed the Connections block.
  //
  // Two ways in, because there are two kinds of selection. A GTFS stop brings it along on its own
  // record (/api/stops?stop_id=, one request for the whole stop). A stop from the TramTracker overlay
  // has no GTFS id to ask by, so it still answers to its StopNo — and StopInfo names the same fields,
  // so both land in the same variables.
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
  // The passenger stop number: TramTracker's flag number, else the tram "#45" from the GTFS name
  // (stop.designation), else a bus/coach stop's PTV flag "Stop ID". NOT stop_code — it's always a copy
  // of stop_id in this feed. No number available → no chip (no fallback).
  // Opened from the TramTracker debug overlay: only TramTracker's own flag number, never the GTFS
  // "#45" (stop.designation) or a PTV bus flag behind it.
  const stopNumber = selected.ttDebug
    ? flagStopNo
    : flagStopNo || stop?.stopNumber || (stop ? busStopNumber(stop) : null);

  // Accessibility for the header chip. For a tram, TramTracker's LIVE low-floor flag for the actual
  // vehicle on this run is the true source (reflects a substituted/mixed vehicle correctly); it falls back
  // to the fleet class, then — for a bare stop selection — the stop's own accessibility (TramTracker
  // easyAccess, then GTFS wheelchair_boarding). `?? ` keeps a live `false` (a high-floor tram) winning
  // over the class default. lowFloor is null for non-trams / when the board lookup missed → fleet wins.
  const accessible =
    ttRun.lowFloor ??
    _accessible ??
    easyAccess ??
    stopDetail?.wheelchairBoarding === WheelchairBoarding.Accessible;
  // Air-con: same precedence — the live per-vehicle flag first, else the static fleet class.
  const airConditioned = ttRun.airConditioned ?? _airConditioned;
  const tripDirection =
    direction_id != null ? directionLabels[direction_id] : null;
  // A bare stop selection has no trip, so show the STOP's own travel direction instead — read straight
  // off the stop, which carries the direction its trips indicate (see scripts/build-stop-directions.ts;
  // GTFS puts none on a stop, so it is derived at ingest). Works for any mode — rail platforms, trams,
  // buses, coaches — with a single dominant direction; station-level rail (no platform granularity),
  // termini and loops have none and simply show no chip. Rail-replacement bus stops are excluded.
  const wantsStopDirection =
    isStopOnly && !!stop && !isRailReplacementStop(stop);
  const platformDir = wantsStopDirection
    ? (stopDetail?.directionId ?? null)
    : null;
  // Direction is read off the GTFS platform, so a TramTracker debug selection has none to show.
  const direction = selected.ttDebug
    ? null
    : (tripDirection ??
      (platformDir != null ? directionLabels[platformDir] : null));

  // Format the destination like the filter/search (getName strips the tram "- Stop Dn" suffix).
  // A stop is named the way the map labels it — TramTracker's name where there is one, the feed's in
  // debug mode (stopDisplayName). `_name` is TramTracker's from its stop info, which is the only source
  // for a stop TramTracker alone serves, so it stands in for the bridged `tt_name`. A ttDebug selection
  // IS the TramTracker overlay, so it keeps TramTracker's name whatever the mode.
  const title =
    (trip_headsign && getName(type ?? RouteType.Bus, trip_headsign)) ||
    // One name: the stop already carries TramTracker's where it has one (resolved at ingest), so there
    // is nothing to choose between here. `_name` is the TramTracker overlay's own name, for a stop that
    // has no GTFS record to carry one.
    formatStopName(_name ?? stop?.name) ||
    // A selected vehicle/trip with no resolvable headsign (and no stop name) → "N/A", matching the search row.
    "N/A";
  // For a rail platform, append "Platform X" to the subtitle (title stays the station name). Only
  // Metro platforms carry platform_code in the feed; regional platforms (e.g. Southern Cross) don't.
  // Rail-replacement bus stops carry a bogus platform_code ("Replacement bus") — exclude them.
  const platformText =
    stop?.platformCode && !isRailReplacementStop(stop)
      ? `Platform ${stop.platformCode}`
      : null;
  const subtitle = [longName ?? cityDirection, platformText]
    .filter(Boolean)
    .join(" · ");
  // Route-variant suffix, in priority order: the running TramTracker variant (from
  // the tram's headboard route number), then the shape-derived variant check.
  const selectedKind = shapeId ? shapeDetails?.get(shapeId)?.kind : undefined;
  // The headboard from the sweep's stop BOARDS, under the same gate the map marker applies: the boards
  // name this tram, and name it on the route being drawn (see sweptSuffixes in maps.tsx, and the Services
  // rows below, which already read it this way).
  //
  // It goes FIRST because it is a statement about the TRAM. The run match below is a statement about the
  // trip, and it fails whenever the feed has attached the tram to the wrong one — which on route 30 it
  // does reliably, tagging those trams with the reverse leg. `onSelectedTrip` then went false on its
  // direction test, the panel dropped TramTracker's answer entirely, and the header derived a letter from
  // the wrong leg's shape: a marker reading "30a" with a header beside it reading "30", and the flip the
  // other way as soon as the run matched again. Remembered sightings second and never over a live one,
  // exactly as the map orders them.
  //
  // NO HEADBOARD. This was the tram's displayed route from the sweep, which is the only thing that
  // could state a running variant ("3a" rather than "3"); GTFS-R states a trip, not a headboard.
  const sweptSuffix = undefined;
  // A TramTracker run that resolved is AUTHORITATIVE, including when it reports no suffix: its headboard
  // states the running variant, so an empty answer means "main route", not "unknown". Falling through to
  // the guess below would brand every swept tram a variant (they never resolve a shape). Matches the map,
  // which is passed the same headboard-derived suffix.
  const knownTramVariant =
    sweptSuffix != null || (onSelectedTrip && ttRun.routeNo !== "");
  // A trip that RESOLVED to no shape (an absent-trip tram) defaults to the variant suffix ("a" for
  // trams), not main: the main route's shape almost always resolves, so a run that doesn't is more
  // likely an off-schedule variant. A trip we haven't resolved YET is a different thing — unknown, not
  // "not main" — and gets no suffix until it lands, so the header doesn't flash "<route>a" while trip →
  // shape resolution is still in flight. Same rule as the map marker and the search rows.
  const shapeResolved =
    !!shapeId || (!!tripId && !!shapelessTripIds?.has(tripId));
  // `??`, not `||`: a departure's `suffix` is only set when the source stated one, and TramTracker
  // stating NO variant ("86" rather than "86d") is an answer, not a gap. With `||` that empty string
  // fell through to the GTFS guess, so an upcoming service listed as "86" from a board sighting opened
  // as "86d" the moment it was clicked — tram 6038's 23:24 run to Dundas St & High St, which the boards
  // named at McKimmies Rd & Plenty Rd with headboard "86" while its GTFS shape is a depot variant.
  // Rows with no TramTracker behind them leave `suffix` undefined and still fall through, which is the
  // GTFS fallback. Matches DeparturesBoard, which already reads it this way.
  // A departure's letter belongs to the departure's ROUTE. Applying it to whatever route the panel is
  // showing invents one: tram 5002's "1d" row, clicked while the tram still ran route 6, put the "d" on
  // the 6 and read "6d". Same guard as the current-run row above, for the same reason.
  const departureSuffix =
    departure && (!departure.routeId || departure.routeId === routeId)
      ? departure.suffix
      : undefined;
  // WHAT THE MARKER IS READING. The server states `isMain` per shape and sends it with the vehicle
  // (VehicleMeta.isMain); the map badge has used that since it stopped waiting on the ~12k-shape
  // metadata payload. This panel was still deriving its own answer from `shapeDetails`, which is
  // LAZILY filled — so for a shape whose detail had not landed the lookup returned "not judged", the
  // suffix was withheld, and the panel printed a bare "109" beside a marker already reading "109a".
  // One vehicle, two sources, two answers.
  //
  // Only where it is an answer about the SAME shape. A merged-variant row or a departure can be showing
  // a shape the vehicle is not running, and the vehicle's verdict says nothing about that one — those
  // still ask shapeDetails.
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

  // Debug only: what each source says about this vehicle, before trip_headsign / iconSuffix above pick
  // one. The panel deliberately prefers TramTracker for a tram, so when the two disagree — a short
  // working, or a tram that changed service mid-shift — the value it drops is otherwise invisible.
  const gtfsHeadsign = trip?.trip_headsign ?? vehicleMeta?.headsign ?? null;
  // Same tri-state as the icon above: only claim a variant when a shape actually resolved. Without the
  // gate this row read "59a" for a vehicle with NO trip and so no shape at all — the "a" being the
  // unresolvable-tram default, not a statement about any pattern — while the header beside it showed a
  // plain "59". A debug row that invents a variant is worse than one that admits GTFS has nothing.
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

  // Debug only: where the trip id this panel is using actually came from, and how strong it is. For a
  // tram the trip is a MATCH — nothing in either feed states it — so its strength is invisible everywhere
  // else on screen, and a wrong one looks exactly like a right one.
  const feedTripId = _vehicleTrip?.tripId ?? null;
  const sweepTripId = sweptTram?.tripId ?? null;
  // A swept vehicle IS the sweep's: maps.tsx builds it and injects the assigned trip, so its "feed" trip
  // is the sweep's own answer, not GTFS-R's.
  const fromSweep = !!vehicleId && approximateIds.has(vehicleId);
  // Which mechanism produced the id, by comparing it against what each one offers. Checked in order of
  // specificity — a clicked departure names its own trip, a swept vehicle's is the fleet-wide assignment,
  // a reported vehicle's is the feed's — rather than off `selected.trip`, which is also set by the
  // variant-match injection and so isn't evidence of a click.
  // Named with the method that actually found it, so this can't read "stop pattern" while the evidence
  // row below reads "stop + time".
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
  // Built from whatever the method that found it can say. A `stop + time` match has only the method and
  // the delta — no pattern was compared — and that thinness is itself the point: it's the weaker tier.
  const tripEvidence = sweptTripMatch
    ? [
        sweptTripMatch.via,
        // The evidence: how many of the tram's own stops the pattern had to contain, in order.
        sweptTripMatch.planStops != null
          ? `${sweptTripMatch.planStops} stops`
          : null,
        // "catalogue" = the variant isn't scheduled today, so the trip's times are an expired day's.
        sweptTripMatch.tier,
        // How far the chosen trip's schedule sat from the tram's prediction.
        Number.isFinite(sweptTripMatch.deltaMs)
          ? `Δ${secs(sweptTripMatch.deltaMs)}`
          : "Δ—",
        // How clear-cut it was: which of its own candidates it got, out of how many, and by what margin
        // over the runner-up. Rank > 1 means another tram took its first choice.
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
  // Do the two independent methods agree? Only asked of a vehicle the FEED placed — there the sweep
  // matched its stop pattern without reference to the feed, so agreement is real corroboration. For a
  // swept vehicle the feed value IS the sweep's (maps.tsx injects it), so there's nothing to compare.
  const tripAgreement = fromSweep
    ? "sweep-placed"
    : !feedTripId
      ? "no feed trip"
      : !sweepTripId
        ? "no sweep trip"
        : feedTripId === sweepTripId
          ? "feed = sweep"
          : "feed ≠ sweep";

  // Stop-selection focus target. A live vehicle's target is handled inside FocusButton (follow mode),
  // which reads the moving position from context so the panel needn't re-render each poll to keep it current.
  const latLng = React.useMemo(() => {
    // TramTracker's own coordinate wins wherever the selection carries one — a stop it alone knows, and
    // a marker clicked in the debug overlay. Focusing the GTFS stop there would move the map off the
    // thing that was clicked, which on a bridged stop is the whole point: the gap between the two
    // coordinates is what the overlay exists to show.
    const ttStop = selected.ttStop;
    if (ttStop) return { lat: ttStop.lat, lng: ttStop.lon };
    return stop ? { lat: stop.lat ?? 0, lng: stop.lon ?? 0 } : null;
  }, [stop, selected.ttStop]);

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
      zoom: Math.max(map.getZoom() ?? 0, focusZoom()),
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
  // raises the mobile sheet to mid so the stop is visible (focusNonce is watched by ResponsiveLayout);
  // it doesn't re-scroll the list here because autoFocus is now off.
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

  // Merged stop timeline (GTFS base + PTV / GTFS-R / TramTracker estimates). A service date anchors
  // the GTFS times to a real day (enabling past/current/next highlighting): a live vehicle supplies
  // its run's date; a departures-board trip supplies the clicked row's date — so selecting a known
  // trip from a stop shows its schedule. A variant/filter selection has neither, so it stays untimed.
  // A tram located through the TramTracker sweep has no GTFS-R trip and so no service date, which leaves
  // every scheduled cell blank (the timeline won't anchor a GTFS local time without a date). The Services
  // board beside it is already showing rows for the SAME trip, each carrying the date — so take it from
  // there rather than inventing one.
  //
  // Gated on `unscheduled`: that flag is exactly the tier-1/tier-2 distinction from the variant matcher.
  // A trip running today has real times for this run; a catalogue fallback's trip expired days ago, and
  // anchoring its 05:22 departure to today would print a confident, entirely fictional timetable. Those
  // keep their blanks.
  const matchedServiceDate = serviceRows.find(
    (row) => row.tripId === gtfsTripId && !row.unscheduled,
  )?.serviceDate;
  // A TRAM's schedule is only rendered when the SWEEP matched the trip being shown.
  //
  // The GTFS-R feed naming a trip isn't enough on its own. It is an unvalidated binding — the feed has
  // put trams on the reverse leg of their route (30, 58, 59, 70, 82, 12, 1 and 109 all did it) and tagged
  // them with trips that had already expired — and printing a timetable off it states, to the minute, when
  // a tram will reach stops it may not be going to. The sweep's claim is the corroborated one: a whole
  // TramTracker stop pattern matched against the route's variants and then settled across the fleet.
  //
  // Without it the rows keep TramTracker's own estimates, which never depended on a service date, and
  // lose only the scheduled column. A tram the sweep doesn't know about at all therefore shows its stops
  // untimed — which is the honest state, since nothing has corroborated that it is on that trip.
  //
  // Trams only: no other mode has a sweep to corroborate anything, so their feed trip stands as before.
  // An explicitly chosen service is also unaffected — a clicked departure carries its own service date
  // ahead of this, and a trip selected from the map or the Services board isn't a vehicle selection.
  const sweepMatchedTrip =
    !!sweptTram?.tripId && gtfsTripId === sweptTram.tripId;
  // The sweep's own answer sits between the feed's and the board's, and it is the one that survives
  // time travel. `startDate` comes from the GTFS-R entry, which 58% of trams don't have at all and a
  // past instant usually doesn't either; `matchedServiceDate` comes from the Services board, which
  // resolves against TODAY (see getTripOrigins) and so goes blank — or worse, wrong — for any other
  // day. Tram 6015 at 20:01 on 11 Sep was both at once: absent from the archived feed, on a Friday
  // trip that doesn't run today, matched to 12 seconds, and showing every row untimed.
  //
  // `tripServiceDate` is the day the MATCHER resolved the trip in, so it is right on both counts, and
  // it is only read once sweepMatchedTrip has already vouched for the trip being shown.
  //
  // Failing the sweep, the FEED's own claim will do — but only when it is a claim about THIS tram: it
  // names the trip we are timing (not a stand-in borrowed for the route) and dates it. That is weaker
  // evidence, PTV's tram trip_ids being wrong often enough that the sweep overrides them where it can,
  // but it is the same trip the MAP is already placing the tram from (scheduled-positions puts a tram on
  // its schedule, and GTFS-R is publishing that trip's stop predictions) — so timing the marker from it
  // while refusing to time the stop list was the inconsistency. It showed while TramTracker was down:
  // every tram opened on a full stop list with no times in it at all, scheduled or estimated, and the
  // only way to get them was to click the same run in the Services board, which comes dated.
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
    // TramTracker is the SOURCE for trams whenever it is answering, so GTFS-R must not fill its
    // silences — see tramTrackerDriving. Asked of the sweep as a whole, not of this tram: a tram it has
    // not placed, on a section it reports nothing from, is TramTracker saying nothing runs there.
    // TramTracker is switched off, so it is never the source for trams and never silences GTFS-R.
    tramTrackerDriving: false,
    tramTrackerStops,
    tramTrackerFromStart,
    // With no estimates behind the tram, the leg it has already run is drawn from the pattern the
    // MAP is drawing — the shape scored against its TramTracker stops — and not from the trip's, which
    // for a catalogue-tier match is a different pattern borrowed for its times. Measured live, 55 of 346
    // trams were in that state: the line showed one route and the stop list another.
    //
    // Only when the two are KNOWN to differ. This used to ask tripShapeMap alone, which is the LIVE
    // trip→shape index — so for any trip the vehicle feed has not reported (a variant row's
    // representative, most obviously) it answered `undefined`, which read as "differs" when it meant
    // "don't know". Selecting route 58's La Trobe Street variant then fetched the stop list of
    // 3-58-vpt-3.6.H, the very shape its trip already runs, alongside the trip's own calls.
    patternShapeId:
      isTram && shapeId && gtfsTripId && tripShape != null && tripShape !== shapeId
        ? shapeId
        : null,
    stopMap,
    // A representative pattern gets NO date, so its rows stay untimed. The vehicle's own `startDate`
    // survives a missing trip_id in the GTFS-R feed — route 59 trams 2020 and 2099 were reported with a
    // start date and time but no trip at all — and anchoring the stand-in trip to it printed that trip's
    // whole timetable as if it were this tram's run. For a tram the vehicle's own sources are gated on
    // the sweep having matched the trip (see vehicleServiceDate).
    // An UNSCHEDULED departure gets none either. Its serviceDate is whichever service day
    // getTripOrigins anchored the run to, whether or not the trip's service actually runs then — so
    // anchoring to it prints the whole timetable of a service that isn't running. That is the same judgement matchedServiceDate already
    // makes just above, gated on the same flag; a row clicked out of the Services board was reaching the
    // timeline without it.
    //
    // The TramTracker estimates are untouched by this: utcAnchor falls back to `estimated`, so a stop
    // TramTracker has spoken about still shows its own time and the run still reads as in progress. What
    // goes is the scheduled column, which is what there is no honest value for.
    serviceDate:
      usingRepTrip || variantOnly || departure?.unscheduled
        ? null
        : (departure?.serviceDate ?? vehicleServiceDate),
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
  // Nothing live to wait on for a tram any more — the timeline is the schedule either way.
  const stopsBadgeLoading = timelineLoading;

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
  // `tripId` is the usual marker of "an individual service is selected" — but a tram located through the
  // TramTracker sweep has no trip to name (the sweep can't identify one), yet TramTracker gives its actual
  // remaining stops. That IS an individual service, so its live stop list qualifies too.
  //
  // A selected VEHICLE with neither also qualifies, on the route's representative pattern (gtfsTripId
  // falls back to it). That's the tram at layover: TramTracker publishes no predictions for one sitting at
  // a stand, so there's no trip and no live pattern, but its route is stated on the headboard. The map's
  // stop layer and the selected-route line both already draw that route's pattern, so listing it here is
  // what makes the three agree. No service date resolves for such a selection, so the rows come out
  // untimed — the pattern is shown, a schedule is not claimed.
  const hasStops =
    (!!tripId || tramTrackerStops.length > 0 || (!!vehicle && !!gtfsTripId)) &&
    (timelineStops.length > 0 || stopsBadgeLoading);
  // serviceRows is populated for a route/variant (shapeTrips) or a live vehicle (vehicleServices: its block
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
          {route && <RouteIcon route={route} size="xl" suffix={iconSuffix} />}
          {stop && (
            <StopIcon
              className="size-6 shrink-0"
              feed={primaryFeed(stop.modes)}
            />
          )}
          {/* A TramTracker-only stop has no GTFS stop to read a mode off, but it is a tram stop by
              definition — TramTracker serves nothing else. */}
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
        {/* min-h-4 reserves one chip row (size-4 icons): a stop's chips (TramTracker stop no, shelter,
            accessibility) load async, and without this the row grows from 0 → 16px and resizes the sheet
            (the mid height is header + a fixed allowance). */}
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
              // "Ran on" once the window has closed: the mask is the pattern's all-time footprint, so on
              // an expired variant it describes days it USED to run — see servicePeriodStatus.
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
              {/* The shapes being DRAWN, one per line — a merged variant still lists both of its paths,
                  but the reissues of one path collapse to the id the selection is actually on (see
                  renderedShapeIds). The trip chip stays the vehicle's OWN trip: the group's other trips
                  are not the one it is running. A bare route/variant selection lists each shape's
                  representative trip. */}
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
        {/* Debug: the raw TramTracker JSON for the selected tram (run response + the stop-board row that
            sourced its live low-floor/air-con). Dev + debug mode only; present only for trams. */}
        {openAlerts === null &&
        process.env.NODE_ENV === "development" &&
        debugMode &&
        ttRun.raw ? (
          <div className="shrink-0">
            <pre className="max-h-48 overflow-auto rounded bg-hover p-2 text-[10px] leading-tight text-ptv-black">
              {JSON.stringify(ttRun.raw, null, 2)}
            </pre>
            {/* What each source says, side by side: the panel picks TramTracker for a tram (see
                trip_headsign), so this is the only place the GTFS value it overrode is visible. A row
                greys out when that source has nothing to say. */}
            {/* minmax(0,1fr) on both value columns: `auto` sized them to content, so the long trip id
                below pushed the third column off the panel. Both can now shrink and truncate. */}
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
              {/* The overlay gate: when this is false every TramTracker value above is ignored, which is
                  otherwise a silent reason for the panel falling back to GTFS. */}
              <dt className="font-semibold">Matches trip</dt>
              <dd className={onSelectedTrip ? "" : "text-inactive"}>
                {onSelectedTrip ? "yes" : "no"}
              </dd>
              <dd />
              {/* How the trip was arrived at. `Trip` names it and where it came from; `Match` shows what
                  the sweep's stop-pattern match rested on — stops compared, which index the pattern came
                  from (a "catalogue" tier means the variant isn't scheduled today, so the trip's times are
                  from an expired service day), how close the chosen trip's schedule was, how many
                  candidates it ranked, and whether another tram wanted the same trip. */}
              <dt className="font-semibold">Trip</dt>
              <dd className={tripId ? "truncate" : "text-inactive"}>
                {tripId ?? "—"}
              </dd>
              <dd className={tripSource ? "truncate" : "text-inactive"}>
                {tripSource ?? "—"}
              </dd>
              {/* Spans both value columns — the evidence is the whole point of these rows and doesn't fit
                  in one. */}
              <dt className="font-semibold">Match</dt>
              <dd
                className={`col-span-2 ${tripEvidence ? "truncate" : "text-inactive"}`}
              >
                {tripEvidence ?? "—"}
              </dd>
              {/* Whether the two independent methods landed on the same trip — bolded when they didn't,
                  which is the case worth looking at. */}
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
              className="flex min-h-0 flex-1 flex-col gap-1"
              data-snap="sections"
            >
              {bareTabs.length > 1 ? (
                <Tabs
                  // Only the two data-backed tabs load; the alert tabs render from data already in hand.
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
                  {/* Only render the draggable divider when there's actually something to redistribute;
                    otherwise the body's gap-2 gives a normal gap between the two sections. */}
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
        {/* Desktop keeps Connections as its own section; the merged layouts fold it into the departures
            board as a tab (see the `connections` prop below). Disruptions is likewise a board tab there
            when there are any — driven by openAlerts so the Hatch banner above switches to it. */}
        {/* A TramTracker-only stop has no stopId, but its connections come from TramTracker's own stop
            info like every other stop's — so it is gated the same way the board below is. */}
        {(isStopOnly || ttStopNo) && (stopId || ttStopNo) && !bare && (
          <Connections info={connections ?? null} routeMap={routeMap} />
        )}
        {(isStopOnly || ttStopNo) && (stopId || ttStopNo) && (
          // Wrapped so the resize hook can treat the board as the PRIMARY (stopsSectionRef) — that's what
          // makes the desktop disruptions accordion's cap (alertsMax) compute for a stop, so it grows into
          // spare space but leaves the board its floor (with Connections reserved above), instead of a flat
          // 50/50 flex split. On the merged layouts alertsRef isn't set, so this stays inert (no cap).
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
