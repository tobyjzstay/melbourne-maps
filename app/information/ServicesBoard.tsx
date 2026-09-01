import { StopDeparture } from "@/types/departures";
import { Route } from "@/types/gtfs";
import { Loader2 } from "lucide-react";
import React from "react";
import { MapContext, SelectedContext, VehicleContext } from "../maps";
import { getTripOrigins, ShapeMeta, ShapeTrip } from "../util";
import { DepartureRow } from "./DeparturesBoard";
import { parseDateTime } from "./format";
import { useSelectDeparture } from "./useSelectDeparture";

// Compare at whole-minute granularity (times render as HH:MM) — a service departing this minute is
// still the "next", not yet passed.
const toMinute = (ms: number) => Math.floor(ms / 60000);

// Stable empty map so a board with no injected runs (or before their origins resolve) doesn't churn.
const EMPTY_ORIGINS = new Map<string, ShapeTrip>();

// The selected variant's trips for today (past + upcoming) as a scrollable list — reuses DepartureRow
// for each (route icon + destination + time). Past rows are greyed; on selection it scrolls to the
// next (first not-yet-departed) service, like the stop timeline scrolls to the current stop.
export function ServicesBoard({
  bare,
  rows,
  loading = false,
  routeMap,
  shapeMetaMap,
  mainShapeIds,
  focusKey,
  recenterOnResize = true,
  variantShapeIds,
  hideAccessibility,
}: {
  bare?: boolean;
  rows: StopDeparture[];
  // The trip list is still being fetched — show a spinner while there's nothing to render yet, so the
  // section doesn't sit blank between selecting a service and its trips arriving.
  loading?: boolean;
  routeMap: Map<string, Route> | null | undefined;
  shapeMetaMap: Map<string, ShapeMeta> | null | undefined;
  mainShapeIds: Set<string> | null | undefined;
  /** Set when every row is the same vehicle (a vehicle's own services) — see DepartureRow. */
  hideAccessibility?: boolean;
  focusKey: string; // changes when the selection changes → re-scroll to the next service
  // Re-center the next service when the list is resized (the section height settles asynchronously).
  // Disabled once the user drags the divider, so manual resizing doesn't yank the scroll position.
  recenterOnResize?: boolean;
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
  const { tripShapeMap } = React.useContext(MapContext);

  // "now" in state (ticked) so past/next advances as time passes without Date.now() in render.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Live vehicles running a trip on this variant that ISN'T in the scheduled rows (an off-schedule /
  // added run, or one whose static reissue the rows missed). Their realtime start_time is unreliable
  // (mangled for trams), so we collect them here and resolve each trip's real GTFS origin below.
  const injectCandidates = React.useMemo(() => {
    if (!variantShapeIds?.length || !vehicleMap?.size)
      return [] as {
        tid: string;
        sid: string;
        routeId: string | null | undefined;
        directionId: number | null | undefined;
        fallbackMs: number;
      }[];
    const shapeSet = new Set(variantShapeIds);
    const seen = new Set(rows.map((r) => r.tripId));
    const out: {
      tid: string;
      sid: string;
      routeId: string | null | undefined;
      directionId: number | null | undefined;
      fallbackMs: number;
    }[] = [];
    vehicleMap.forEach((v) => {
      const tid = v.trip?.tripId;
      if (!tid || seen.has(tid)) return;
      const sid = tripShapeMap?.get(tid);
      if (!sid || !shapeSet.has(sid)) return; // not running this variant
      const startMs =
        v.trip?.startDate && v.trip?.startTime
          ? parseDateTime(v.trip.startDate, v.trip.startTime)?.getTime()
          : undefined;
      out.push({
        tid,
        sid,
        routeId: v.trip?.routeId,
        directionId: v.trip?.directionId,
        // Only used until the real origin resolves (or for a trip absent from the static feed).
        fallbackMs: startMs ?? (v.timestamp ? Number(v.timestamp) * 1000 : now),
      });
      seen.add(tid);
    });
    return out;
  }, [rows, variantShapeIds, vehicleMap, tripShapeMap, now]);

  // Resolve the injected trips' real GTFS origins, keyed by the id set so it refetches only when the set
  // changes — not every poll. The map also carries the true scheduled/unscheduled status per trip.
  const injectKey = React.useMemo(
    () =>
      injectCandidates
        .map((c) => c.tid)
        .sort()
        .join(","),
    [injectCandidates],
  );
  // Keyed by the id set (see useTramTrackerRun): a changed/empty key renders the stable empty map until
  // the fetch lands, so there's no synchronous reset setState in the effect.
  const [originState, setOriginState] = React.useState<{
    key: string;
    map: Map<string, ShapeTrip>;
  }>({ key: "", map: EMPTY_ORIGINS });
  React.useEffect(() => {
    if (!injectKey) return;
    let cancelled = false;
    getTripOrigins(injectKey.split(","))
      .then((trips) => {
        if (!cancelled)
          setOriginState({
            key: injectKey,
            map: new Map(trips.map((t) => [t.tripId, t])),
          });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [injectKey]);
  const originMap =
    originState.key === injectKey ? originState.map : EMPTY_ORIGINS;

  // Merge the static services with the injected live runs, each placed at its real GTFS origin (falling
  // back to the realtime start only until the origin resolves). A run scheduled today reads LIVE; a
  // genuinely off-schedule one stays UNSCHEDULED — matching the filter's variant dot.
  const allRows = React.useMemo(() => {
    if (injectCandidates.length === 0) return rows;
    const extras: StopDeparture[] = [];
    for (const c of injectCandidates) {
      const meta = shapeMetaMap?.get(c.sid);
      const rid = c.routeId ?? meta?.route_id;
      if (!rid) continue;
      const r = routeMap?.get(rid);
      const origin = originMap.get(c.tid);
      extras.push({
        tripId: c.tid,
        routeId: rid,
        routeType: r?.route_type ?? -1,
        routeNumber: r?.route_short_name ?? "",
        destination: (
          origin?.destination ||
          meta?.headsign ||
          r?.route_long_name ||
          ""
        ).trim(),
        directionId:
          c.directionId ?? origin?.directionId ?? meta?.direction ?? null,
        shapeId: c.sid,
        scheduled: origin?.scheduled ?? new Date(c.fallbackMs).toISOString(),
        endScheduled: origin?.end,
        estimated: null,
        // Real origin known → its true status; before it resolves (or trip absent) → UNSCHEDULED.
        unscheduled: origin ? origin.unscheduled : true,
      });
    }
    if (!extras.length) return rows;
    return [...rows, ...extras].sort((a, b) =>
      a.scheduled.localeCompare(b.scheduled),
    );
  }, [rows, injectCandidates, originMap, shapeMetaMap, routeMap]);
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
      ref={listRef}
      data-snap-list
      // A user scroll of the list exits follow mode so we stop yanking it back to the next service.
      onWheel={() => setAutoFocus(false)}
      onTouchMove={() => setAutoFocus(false)}
      className="relative -mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
      style={bare ? { paddingBottom: "8px" } : undefined}
    >
      {allRows.map((d, i) => (
        <DepartureRow
          key={`${d.tripId}-${i}`}
          d={d}
          routeMap={routeMap}
          shapeMetaMap={shapeMetaMap}
          mainShapeIds={mainShapeIds}
          tripVehicleId={tripVehicleId}
          onSelect={onSelectDeparture}
          passed={nextIndex < 0 || i < nextIndex}
          rowRef={i === scrollIndex ? nextRef : undefined}
          statusDot
          hideAccessibility={hideAccessibility}
          now={now}
        />
      ))}
    </ol>
  );
}
