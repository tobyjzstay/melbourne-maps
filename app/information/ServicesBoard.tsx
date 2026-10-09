import type { Route } from "@/types/route";
import { StopDeparture } from "@/types/departures";
import { Loader2 } from "lucide-react";
import React from "react";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { MapContext, SelectedContext, VehicleContext } from "../map/maps";
import { getTrips } from "../util";
import type { Trip } from "@/types/trip";
import type { ShapeDetail } from "@/types/shape";
import { DepartureRow } from "./DeparturesBoard";
import { parseDateTime } from "./format";
import { useSelectDeparture } from "./useSelectDeparture";
import { useFrozenAt, useNow } from "../hooks/useClock";

// Compare at whole-minute granularity (times render as HH:MM) — a service departing this minute is
// still the "next", not yet passed.
const toMinute = (ms: number) => Math.floor(ms / 60000);

// Stable empty map so a board with no injected runs (or before their origins resolve) doesn't churn.
const EMPTY_ORIGINS = new Map<string, Trip>();

// The selected variant's trips for today (past + upcoming) as a scrollable list — reuses DepartureRow
// for each (route icon + destination + time). Past rows are greyed; on selection it scrolls to the
// next (first not-yet-departed) service, like the stop timeline scrolls to the current stop.
export function ServicesBoard({
  bare,
  rows,
  loading = false,
  routeMap,
  shapeDetails,
  mainShapeIds,
  focusKey,
  recenterOnResize = true,
  variantShapeIds,
  hideAccessibility,
}: {
  bare?: boolean;
  focusKey: string; // changes when the selection changes → re-scroll to the next service
  /** Set when every row is the same vehicle (a vehicle's own services) — see DepartureRow. */
  hideAccessibility?: boolean;
  // The trip list is still being fetched — show a spinner while there's nothing to render yet, so the
  // section doesn't sit blank between selecting a service and its trips arriving.
  loading?: boolean;
  mainShapeIds: Set<string> | null | undefined;
  // Re-center the next service when the list is resized (the section height settles asynchronously).
  // Disabled once the user drags the divider, so manual resizing doesn't yank the scroll position.
  recenterOnResize?: boolean;
  routeMap: Map<string, Route> | null | undefined;
  rows: StopDeparture[];
  shapeDetails: Map<string, ShapeDetail> | null | undefined;
  // The selected variant's shape_ids (a route/variant selection only) — enables surfacing live vehicles
  // running an UNSCHEDULED trip on this variant (one absent from the static `rows`), so an off-schedule
  // service still appears. Undefined for a vehicle's own block chain or a stop board (no augmenting).
  variantShapeIds?: string[];
}) {
  // Owns the live-vehicle-aware selection (see DeparturesView) so per-poll updates stay in this board.
  const { tripVehicleId, onSelectDeparture } = useSelectDeparture();
  // Live vehicles + trip→shape, to append unscheduled runs on this variant. Both change per poll, but
  // this board already re-renders each poll (useSelectDeparture reads VehicleContext), so no new cost.
  const vehicleMap = React.useContext(VehicleContext);
  // Everything this board needed out of the TramTracker sweep now rides on the vehicles themselves
  // (see TramBoard): the shape a sweep-only tram was matched to, and TramTracker's estimate for the
  // origin of the trip it is running. So the board no longer subscribes to the sweep at all.
  const { tripShapeMap, vehicleMetaMap } = React.useContext(MapContext);

  // The app clock, ticked, so "past" and "next" advance without a Date.now() in render.
  const now = useNow(30_000);

  // Live vehicles running a trip on this variant that ISN'T in the scheduled rows (an off-schedule /
  // added run, or one whose static reissue the rows missed). Their realtime start_time is unreliable
  // (mangled for trams), so we collect them here and resolve each trip's real GTFS origin below.
  const injectCandidates = React.useMemo(() => {
    if (!variantShapeIds?.length || !vehicleMap?.size)
      return [] as {
        directionId: number | null | undefined;
        fallbackMs: number;
        fleetNumber: string;
        routeId: string | null | undefined;
        sid: string;
        tid: string;
        tripId: string | null;
      }[];
    const shapeSet = new Set(variantShapeIds);
    const seen = new Set(rows.map((r) => r.tripId));
    // The shape a vehicle is on, resolved the way the marker and the status dot resolve it: the feed's
    // trip first, so all three land on the same variant, then the sweep's own matched shape — which is
    // the ONLY one a tram the GTFS-R feed can't see has. tripShapeMap is grown by walking that feed, so
    // a sweep-only tram has no entry in it at all. Route 67a at 20:01 on 11/09 was exactly that: its
    // variant lit an unscheduled dot off a tram TramTracker alone could see, and this list, looking the
    // shape up through the feed only, found nothing to put in it.
    const shapeOf = (
      vehicle: transit_realtime.IVehiclePosition,
      tripId: string,
    ) =>
      tripShapeMap?.get(tripId) ??
      vehicleMetaMap.get(String(vehicle.vehicle?.id ?? ""))?.board?.shapeId ??
      undefined;
    const out: {
      directionId: number | null | undefined;
      fallbackMs: number;
      fleetNumber: string;
      routeId: string | null | undefined;
      sid: string;
      tid: string;
      tripId: string | null;
    }[] = [];
    vehicleMap.forEach((v, key) => {
      const tid = v.trip?.tripId;
      // A tram with a SHAPE but no trip still belongs here. The sweep drops the trip when nothing
      // scheduled fitted the run (see coherentShapeForTrip's Infinity rule) and keeps the variant it
      // scored — which is the definition of an unscheduled run, and exactly what the variant's dot is
      // lit for. Keying the injection on a trip id meant those trams could never be injected, so the
      // section rendered its heading over an empty list: route 11 to Docklands, tram 6022, whose match
      // scored 34 on the stop pattern with no scheduled trip within the horizon.
      //
      // Keyed by the map key instead, so the row is still unique per vehicle.
      const fleetNumber = String(v.vehicle?.id ?? key);
      const sid = tid
        ? shapeOf(v, tid)
        : vehicleMetaMap.get(fleetNumber)?.board?.shapeId;
      if (!sid || !shapeSet.has(sid)) return; // not running this variant
      const rowKey = tid ?? `live:${fleetNumber}`;
      if (seen.has(rowKey)) return;
      const startMs =
        v.trip?.startDate && v.trip?.startTime
          ? parseDateTime(v.trip.startDate, v.trip.startTime)?.getTime()
          : undefined;
      out.push({
        tid: rowKey,
        fleetNumber,
        // No trip means no origin to resolve and no schedule to claim — the row shows the run itself.
        tripId: tid ?? null,
        sid,
        routeId: v.trip?.routeId,
        directionId: v.trip?.directionId,
        // Only used until the real origin resolves (or for a trip absent from the static feed).
        fallbackMs: startMs ?? (v.timestamp ? Number(v.timestamp) * 1000 : now),
      });
      seen.add(rowKey);
    });
    return out;
  }, [rows, variantShapeIds, vehicleMap, tripShapeMap, vehicleMetaMap, now]);

  // Resolve the injected trips' real GTFS origins, keyed by the id set so it refetches only when the set
  // changes — not every poll. The map also carries the true scheduled/unscheduled status per trip.
  const injectKey = React.useMemo(
    () =>
      injectCandidates
        .flatMap((c) => (c.tripId ? [c.tripId] : []))
        .sort()
        .join(","),
    [injectCandidates],
  );
  // Keyed by the id set (see useTramTrackerRun): a changed/empty key renders the stable empty map until
  // the fetch lands, so there's no synchronous reset setState in the effect.
  const [originState, setOriginState] = React.useState<{
    key: string;
    map: Map<string, Trip>;
  }>({ key: "", map: EMPTY_ORIGINS });
  // A row's origin is stated on the service day being viewed, not on this one — see getTripOrigins.
  const frozenAt = useFrozenAt();
  React.useEffect(() => {
    if (!injectKey) return;
    let cancelled = false;
    getTrips({ tripIds: injectKey.split(","), at: frozenAt })
      .then((trips) => {
        if (!cancelled)
          setOriginState({
            key: injectKey,
            map: new Map(trips.map((trip) => [trip.id, trip])),
          });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [injectKey, frozenAt]);
  const originMap =
    originState.key === injectKey ? originState.map : EMPTY_ORIGINS;

  // Merge the static services with the injected live runs, each placed at its real GTFS origin (falling
  // back to the realtime start only until the origin resolves). A run scheduled today reads LIVE; a
  // genuinely off-schedule one stays UNSCHEDULED — matching the filter's variant dot.
  const allRows = React.useMemo(() => {
    const extras: StopDeparture[] = [];
    // Empty for a vehicle's own services — there is no variant to inject onto — which is why the
    // estimate pass below must not sit behind an early return for it.
    for (const c of injectCandidates) {
      const meta = shapeDetails?.get(c.sid);
      const rid = c.routeId ?? meta?.routeId;
      if (!rid) continue;
      const r = routeMap?.get(rid);
      const origin = c.tripId ? originMap.get(c.tripId) : undefined;
      extras.push({
        tripId: c.tripId ?? "",
        routeId: rid,
        routeType: r?.type ?? -1,
        routeNumber: r?.shortName ?? "",
        destination: (
          origin?.headsign ||
          meta?.headsign ||
          r?.longName ||
          ""
        ).trim(),
        directionId:
          c.directionId ?? origin?.directionId ?? meta?.direction ?? null,
        shapeId: c.sid,
        scheduled: origin?.scheduled ?? new Date(c.fallbackMs).toISOString(),
        endScheduled: origin?.end,
        originStopId: origin?.originStopId ?? null,
        estimated: null,
        // The vehicle this row IS. Without it the row is inert: clicking a departure pins the live
        // vehicle by `vehicleRef`/`vehicleNo` (see useSelectDeparture), and the row's status dot is read
        // off that vehicle's own evidence — so an injected run with neither could not be selected and
        // carried no dot, which is what tram 6018's unscheduled 86a row did.
        vehicleRef: c.fleetNumber || null,
        vehicleNo: Number.isNaN(Number(c.fleetNumber))
          ? null
          : Number(c.fleetNumber),
        // Real origin known → its true status; before it resolves, or with no trip at all → UNSCHEDULED,
        // which also stops the row printing a scheduled time it hasn't got (see DeparturesBoard).
        unscheduled: origin ? origin.unscheduled : true,
      });
    }
    const all = extras.length
      ? [...rows, ...extras].sort((a, b) =>
          a.scheduled.localeCompare(b.scheduled),
        )
      : rows;

    // A row's `scheduled` is its trip's FIRST-stop departure (see Trip.scheduled). Where a tram is
    // running that trip and TramTracker has said something about that same stop, show the two together —
    // schedule struck through, estimate beside it — which is exactly how the stop timeline renders a row
    // it has both for. Without it a service the map could see running late still read as its timetable.
    //
    // Only the tram's OWN trip qualifies. A scheduled service no tram has been assigned has nothing to
    // estimate from, and inventing one from a nearby vehicle would be a guess.
    //
    // The server sends only the ONE prediction that can ever be read here — the one for the trip's own
    // origin (TramBoard.originEstimate) — instead of the ~9 upcoming stops a tram carries. Measured
    // over 40 trams, none of their estimate windows reached the origin of the trip they were on, so
    // the other ~1,430 entries across the fleet were 7.5 KB a beat that nothing could render.
    const estimateFor = new Map<string, { estimated: string; stopId: string }>();
    for (const [key, vehicle] of vehicleMap) {
      const tripId = vehicle.trip?.tripId;
      const origin = vehicleMetaMap.get(key)?.board?.originEstimate;
      if (tripId && origin) estimateFor.set(tripId, origin);
    }
    if (estimateFor.size === 0) return all;
    return all.map((row) => {
      if (row.estimatedTt || !row.tripId || !row.originStopId) return row;
      const estimate = estimateFor.get(row.tripId);
      // Still checked against the row's own origin: an injected run need not start where the trip's
      // schedule says, and the prediction is for the scheduled origin.
      return estimate && estimate.stopId === row.originStopId
        ? { ...row, estimatedTt: estimate.estimated }
        : row;
    });
  }, [
    rows,
    injectCandidates,
    originMap,
    shapeDetails,
    routeMap,
    vehicleMap,
    vehicleMetaMap,
  ]);
  const listRef = React.useRef<HTMLOListElement | null>(null);
  const nextRef = React.useRef<HTMLLIElement | null>(null);

  // The "next" service = the first that hasn't departed; earlier rows are passed. -1 → all departed.
  const nowMin = toMinute(now);
  const nextIndex = allRows.findIndex(
    (d) => toMinute(new Date(d.scheduled).getTime()) >= nowMin,
  );
  // Scroll target: the next service, or — when the day's services are all done — the last one.
  const scrollIndex = nextIndex >= 0 ? nextIndex : allRows.length - 1;

  // Follow mode (see SelectedContext): keep the next service centred while it's on. Re-centres on: the
  // next service advancing (scrollIndex), the Focus button re-arming (focusNonce), a new selection
  // (focusKey), or a section resize (divider drag / async height settle) while recentring is enabled.
  // clientHeight/scrollHeight only change on layout, never on a user scroll, and the "now" tick changes
  // none of these — so this doesn't fight the user. Off once the user scrolls (onWheel/onTouchMove).
  const { autoFocus, setAutoFocus, focusNonce } =
    React.useContext(SelectedContext);
  // Row-aligned centring, matching StopTimeline. Set the list's own scrollTop directly rather than
  // el.scrollIntoView({ block: "center" }): scrollIntoView also scrolls ancestor containers and centres
  // relative to the viewport, which left the next service off-centre within the list on init. offsetTop
  // is relative to the (position:relative) <ol>, so it's a clean multiple of the row height.
  const scrollToNext = React.useCallback(
    (smooth = false) => {
      const list = listRef.current;
      const el = nextRef.current;
      if (!list || !el || scrollIndex < 0) return;
      const rowH = el.offsetHeight || 1;
      const rowsAbove = Math.max(
        0,
        Math.round((list.clientHeight / rowH - 1) / 2),
      );
      const top = Math.max(0, el.offsetTop - rowsAbove * rowH);
      // Smooth only when the next service advanced (or Focus re-armed) — see the effect below; resize
      // re-centres and the first placement snap instantly.
      if (smooth) list.scrollTo({ top, behavior: "smooth" });
      else list.scrollTop = top;
    },
    [scrollIndex],
  );

  const last = React.useRef({ idx: -1, nonce: -1, size: "", key: "" });
  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || scrollIndex < 0) return;
    const size = recenterOnResize
      ? `${list.clientHeight}:${list.scrollHeight}`
      : last.current.size;
    const prev = last.current;
    // A fresh mount (switching to this tab, or a new selection) has no scroll position to preserve, so
    // centre once regardless of follow state. `autoFocus` is shared and stays off after the user scrolled
    // this list earlier; without this, switching away and back would land at the top instead of centring.
    const firstRun = prev.idx === -1;
    const changed =
      prev.idx !== scrollIndex ||
      prev.nonce !== focusNonce ||
      prev.size !== size ||
      prev.key !== focusKey;
    // Animate a re-centre that keeps the SAME list at the SAME size — the next service advanced, or Focus
    // was re-armed. A new selection (focusKey), first mount, or a height settle (size) snaps instantly.
    const smooth = !firstRun && prev.key === focusKey && prev.size === size;
    last.current = { idx: scrollIndex, nonce: focusNonce, size, key: focusKey };
    if ((!autoFocus && !firstRun) || !changed) return;
    scrollToNext(smooth);
  });

  // The mobile bottom sheet resizes via a CSS height animation (no React commit), so the effect above
  // can't re-run to re-centre. Observe the list itself and re-centre on any resize while follow is on —
  // e.g. dragging the sheet full→mid keeps the next service centred. recenterOnResize is off once the
  // user drags the desktop divider, so manual resizing there isn't yanked back.
  React.useEffect(() => {
    const list = listRef.current;
    if (!list || !recenterOnResize) return;
    const ro = new ResizeObserver(() => {
      if (autoFocus) scrollToNext();
    });
    ro.observe(list);
    return () => ro.disconnect();
  }, [autoFocus, recenterOnResize, scrollToNext]);

  // Spinner only while we have nothing to show yet — once trips are present they render even if more are
  // still landing (mirrors StopTimeline).
  if (loading && allRows.length === 0) {
    return (
      <div className="flex list-placeholder items-center justify-center">
        <Loader2 className="animate-spin" />
      </div>
    );
  }

  return (
    <ol
      className="relative -mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
      data-snap-list
      onTouchMove={() => setAutoFocus(false)}
      // A user scroll of the list exits follow mode so we stop yanking it back to the next service.
      onWheel={() => setAutoFocus(false)}
      ref={listRef}
      style={bare ? { paddingBottom: "8px" } : undefined}
    >
      {allRows.map((d, i) => (
        <DepartureRow
          d={d}
          hideAccessibility={hideAccessibility}
          key={`${d.tripId}-${i}`}
          mainShapeIds={mainShapeIds}
          now={now}
          onSelect={onSelectDeparture}
          passed={nextIndex < 0 || i < nextIndex}
          routeMap={routeMap}
          rowRef={i === scrollIndex ? nextRef : undefined}
          shapeDetails={shapeDetails}
          statusDot
          tripVehicleId={tripVehicleId}
        />
      ))}
    </ol>
  );
}
