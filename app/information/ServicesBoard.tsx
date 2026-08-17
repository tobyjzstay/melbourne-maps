import { StopDeparture } from "@/types/departures";
import { Route } from "@/types/gtfs";
import React from "react";
import { SelectedContext } from "../maps";
import { ShapeMeta } from "../util";
import { DepartureRow } from "./DeparturesBoard";
import { useSelectDeparture } from "./useSelectDeparture";

// Compare at whole-minute granularity (times render as HH:MM) — a service departing this minute is
// still the "next", not yet passed.
const toMinute = (ms: number) => Math.floor(ms / 60000);

// The selected variant's trips for today (past + upcoming) as a scrollable list — reuses DepartureRow
// for each (route icon + destination + time). Past rows are greyed; on selection it scrolls to the
// next (first not-yet-departed) service, like the stop timeline scrolls to the current stop.
export function ServicesBoard({
  bare,
  rows,
  routeMap,
  shapeMetaMap,
  mainShapeIds,
  focusKey,
  recenterOnResize = true,
}: {
  bare?: boolean;
  rows: StopDeparture[];
  routeMap: Map<string, Route> | null | undefined;
  shapeMetaMap: Map<string, ShapeMeta> | null | undefined;
  mainShapeIds: Set<string> | null | undefined;
  focusKey: string; // changes when the selection changes → re-scroll to the next service
  // Re-center the next service when the list is resized (the section height settles asynchronously).
  // Disabled once the user drags the divider, so manual resizing doesn't yank the scroll position.
  recenterOnResize?: boolean;
}) {
  // Owns the live-vehicle-aware selection (see DeparturesView) so per-poll updates stay in this board.
  const { tripVehicleId, onSelectDeparture } = useSelectDeparture();
  const listRef = React.useRef<HTMLOListElement | null>(null);
  const nextRef = React.useRef<HTMLLIElement | null>(null);

  // "now" in state (ticked) so past/next advances as time passes without Date.now() in render.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // The "next" service = the first that hasn't departed; earlier rows are passed. -1 → all departed.
  const nowMin = toMinute(now);
  const nextIndex = rows.findIndex(
    (d) => toMinute(new Date(d.scheduled).getTime()) >= nowMin,
  );
  // Scroll target: the next service, or — when the day's services are all done — the last one.
  const scrollIndex = nextIndex >= 0 ? nextIndex : rows.length - 1;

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
      {rows.map((d, i) => (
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
          now={now}
        />
      ))}
    </ol>
  );
}
