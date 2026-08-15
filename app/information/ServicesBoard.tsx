import { StopDeparture } from "@/types/departures";
import { Route } from "@/types/gtfs";
import React from "react";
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
  rows,
  routeMap,
  shapeMetaMap,
  mainShapeIds,
  focusKey,
  recenterOnResize = true,
}: {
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

  // Scroll the target service into view once per selection (mirrors StopTimeline). No dependency array —
  // the guard re-scrolls when the <ol> is a new DOM node (re-mount) even if focusKey is unchanged, but
  // not on every "now" tick. It also re-scrolls when the list's box (clientHeight) or content
  // (scrollHeight) changes: the section height is measured asynchronously (useResizableSecondary) and,
  // on first selection, the rows stream in and settle their heights after the first scroll — both would
  // otherwise leave the target off-centre. clientHeight/scrollHeight only change on layout, never on a
  // user scroll, so this doesn't fight manual scrolling, and neither changes on the "now" tick.
  const lastScrolledKey = React.useRef<string | null>(null);
  const lastScrolledList = React.useRef<HTMLOListElement | null>(null);
  const lastScrolledSize = React.useRef("");
  React.useLayoutEffect(() => {
    if (scrollIndex < 0) return;
    const list = listRef.current;
    const el = nextRef.current;
    if (!list || !el) return;
    const size = `${list.clientHeight}:${list.scrollHeight}`;
    // Track size every render so toggling recenterOnResize (drag start) can't itself trigger a scroll;
    // only an actual change re-centers, and only while recentering is enabled.
    const sizeChanged = recenterOnResize && size !== lastScrolledSize.current;
    lastScrolledSize.current = size;
    if (
      focusKey === lastScrolledKey.current &&
      list === lastScrolledList.current &&
      !sizeChanged
    )
      return;
    lastScrolledKey.current = focusKey;
    lastScrolledList.current = list;
    el.scrollIntoView({ block: "center" });
  });

  return (
    <ol
      ref={listRef}
      data-snap-list
      className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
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
