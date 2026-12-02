import type { Route } from "@/types/route";
import { StopDeparture } from "@/types/departures";
import { Loader2 } from "lucide-react";
import React from "react";
import { MapContext, SelectedContext, VehicleContext } from "../map/maps";
import { getTrips } from "../util";
import type { Trip } from "@/types/trip";
import type { ShapeDetail } from "@/types/shape";
import { DepartureRow } from "./DeparturesBoard";
import { parseDateTime } from "./format";
import { useSelectDeparture } from "./useSelectDeparture";
import { useFrozenAt, useNow } from "../hooks/useClock";

// Times render as HH:MM, so a service departing this minute is still the next, not yet passed.
const toMinute = (ms: number) => Math.floor(ms / 60000);

// Stable, so a board with no injected runs (or before their origins resolve) doesn't churn.
const EMPTY_ORIGINS = new Map<string, Trip>();

// The selected variant's trips for today, past greyed, scrolled to the next service on selection like the
// stop timeline scrolls to the current stop.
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
  focusKey: string; // changes with the selection → re-scroll to the next service
  /** Every row is the same vehicle (a vehicle's own services); see DepartureRow. */
  hideAccessibility?: boolean;
  // Show a spinner rather than a blank section between selecting a service and its trips arriving.
  loading?: boolean;
  mainShapeIds: Set<string> | null | undefined;
  // Re-centre the next service when the list resizes (the section height settles asynchronously). Off
  // once the user drags the divider, so manual resizing doesn't yank the scroll.
  recenterOnResize?: boolean;
  routeMap: Map<string, Route> | null | undefined;
  rows: StopDeparture[];
  shapeDetails: Map<string, ShapeDetail> | null | undefined;
  // Route/variant selections only: lets live vehicles running an unscheduled trip on this variant (absent
  // from `rows`) appear. Undefined for a vehicle's own block chain or a stop board.
  variantShapeIds?: string[];
}) {
  // Owns the live-vehicle-aware selection (see DeparturesView), so per-poll updates stay in this board.
  const { tripVehicleId, onSelectDeparture } = useSelectDeparture();
  // Both change per poll, but this board already re-renders each poll (useSelectDeparture reads
  // VehicleContext).
  const vehicleMap = React.useContext(VehicleContext);
  const { tripShapeMap } = React.useContext(MapContext);

  // Ticked, so "past" and "next" advance without a Date.now() in render.
  const now = useNow(30_000);

  // Live vehicles on this variant whose trip isn't in the scheduled rows (an added run, or a static
  // reissue the rows missed). Their realtime start_time is unreliable (mangled for trams), so each trip's
  // real GTFS origin is resolved below.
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
    // Resolved as the marker and the status dot resolve it, so all three land on the same variant.
    const shapeOf = (tripId: string) => tripShapeMap?.get(tripId) ?? undefined;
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
      // A tram with a shape but no trip still belongs here: the sweep drops the trip when nothing
      // scheduled fits the run (see coherentShapeForTrip) and keeps the scored variant, which is exactly
      // an unscheduled run. Keyed by the map key instead (route 11 to Docklands, tram 6022, used to
      // render an empty list).
      const fleetNumber = String(v.vehicle?.id ?? key);
      const sid = tid ? shapeOf(tid) : undefined;
      if (!sid || !shapeSet.has(sid)) return;
      const rowKey = tid ?? `live:${fleetNumber}`;
      if (seen.has(rowKey)) return;
      const startMs =
        v.trip?.startDate && v.trip?.startTime
          ? parseDateTime(v.trip.startDate, v.trip.startTime)?.getTime()
          : undefined;
      out.push({
        tid: rowKey,
        fleetNumber,
        // No trip, no origin to resolve or schedule to claim: the row shows the run itself.
        tripId: tid ?? null,
        sid,
        routeId: v.trip?.routeId,
        directionId: v.trip?.directionId,
        // Until the real origin resolves, or for a trip absent from the static feed.
        fallbackMs: startMs ?? (v.timestamp ? Number(v.timestamp) * 1000 : now),
      });
      seen.add(rowKey);
    });
    return out;
  }, [rows, variantShapeIds, vehicleMap, tripShapeMap, now]);

  // Keyed by the id set, so it refetches only when the set changes. Also carries each trip's true
  // scheduled/unscheduled status.
  const injectKey = React.useMemo(
    () =>
      injectCandidates
        .flatMap((c) => (c.tripId ? [c.tripId] : []))
        .sort()
        .join(","),
    [injectCandidates],
  );
  // Keyed by the id set (see useTramTrackerRun): a changed key renders the stable empty map until the
  // fetch lands, with no synchronous reset in the effect.
  const [originState, setOriginState] = React.useState<{
    key: string;
    map: Map<string, Trip>;
  }>({ key: "", map: EMPTY_ORIGINS });
  // A row's origin is stated on the service day being viewed (see getTripOrigins).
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

  // The static services plus the injected runs at their real GTFS origins. A run scheduled today reads
  // LIVE; a genuinely off-schedule one stays UNSCHEDULED, matching the filter's variant dot.
  const allRows = React.useMemo(() => {
    const extras: StopDeparture[] = [];
    // Empty for a vehicle's own services: there's no variant to inject onto.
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
        // Without it the row is inert: a departure click pins the vehicle by `vehicleRef`/`vehicleNo`
        // (see useSelectDeparture) and the status dot reads that vehicle's evidence (tram 6018's 86a row
        // had neither).
        vehicleRef: c.fleetNumber || null,
        vehicleNo: Number.isNaN(Number(c.fleetNumber))
          ? null
          : Number(c.fleetNumber),
        // UNSCHEDULED until the origin resolves, which also stops the row printing a scheduled time it
        // hasn't got (see DeparturesBoard).
        unscheduled: origin ? origin.unscheduled : true,
      });
    }
    const all = extras.length
      ? [...rows, ...extras].sort((a, b) =>
          a.scheduled.localeCompare(b.scheduled),
        )
      : rows;

    return all;
  }, [rows, injectCandidates, originMap, shapeDetails, routeMap]);
  const listRef = React.useRef<HTMLOListElement | null>(null);
  const nextRef = React.useRef<HTMLLIElement | null>(null);

  // The first service not yet departed; -1 → all departed.
  const nowMin = toMinute(now);
  const nextIndex = allRows.findIndex(
    (d) => toMinute(new Date(d.scheduled).getTime()) >= nowMin,
  );
  // The next service, or the last once the day's services are done.
  const scrollIndex = nextIndex >= 0 ? nextIndex : allRows.length - 1;

  // Follow mode (see SelectedContext): keep the next service centred. Re-centres when it advances, on
  // Focus (focusNonce), a new selection (focusKey), or a resize while recentring is enabled. None of
  // these change on a user scroll or the "now" tick, so it doesn't fight the user; scrolling turns follow
  // off.
  const { autoFocus, setAutoFocus, focusNonce } =
    React.useContext(SelectedContext);
  // Row-aligned centring, matching StopTimeline. scrollTop directly: scrollIntoView also scrolls
  // ancestors and centres on the viewport, leaving the next service off-centre in the list. offsetTop is
  // relative to the (position:relative) <ol>, so it's a multiple of the row height.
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
      // Smooth only when the next service advanced or Focus re-armed; resizes and first placement snap.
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
    // A fresh mount (a tab switch, a new selection) centres once regardless of follow state: `autoFocus`
    // is shared and stays off after an earlier scroll, so switching back would land at the top.
    const firstRun = prev.idx === -1;
    const changed =
      prev.idx !== scrollIndex ||
      prev.nonce !== focusNonce ||
      prev.size !== size ||
      prev.key !== focusKey;
    // Animate only a re-centre of the same list at the same size; a new selection, first mount or a
    // height settle snaps.
    const smooth = !firstRun && prev.key === focusKey && prev.size === size;
    last.current = { idx: scrollIndex, nonce: focusNonce, size, key: focusKey };
    if ((!autoFocus && !firstRun) || !changed) return;
    scrollToNext(smooth);
  });

  // The mobile sheet resizes by CSS height animation (no React commit), so the effect above can't re-run;
  // observe the list and re-centre on resize while follow is on (e.g. dragging the sheet full→mid).
  React.useEffect(() => {
    const list = listRef.current;
    if (!list || !recenterOnResize) return;
    const ro = new ResizeObserver(() => {
      if (autoFocus) scrollToNext();
    });
    ro.observe(list);
    return () => ro.disconnect();
  }, [autoFocus, recenterOnResize, scrollToNext]);

  // Only while there's nothing to show yet; trips already present render while more land (as
  // StopTimeline).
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
      // A user scroll exits follow mode.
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
