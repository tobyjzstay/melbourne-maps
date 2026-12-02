import { WheelchairBoarding } from "@/types/gtfs";
import { Accessibility, Loader2 } from "lucide-react";
import React from "react";
import { Badge } from "../components/Badge";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { formatStopName } from "../lib/stop-name";
import { SelectedContext } from "../map/maps";
import { PASSED_STOP_COLOR } from "./format";
import { StopTimes } from "./StopTimes";
import { LatLng, TimelineStop } from "./types";
import { useNow } from "../hooks/useClock";

// Times are compared as instants, not rounded to the displayed minute. Against where trams actually were
// (12,125 judgements over two hours of PM peak), picking the current stop by minute was right 37.2% of the
// time against 50.6% for instants, and lagged a mean 0.62 stops against 0.27. It also keeps the timeline in
// step with the marker, which leaves a stop at its stated time (see legProgress).

type StopRowProps = {
  color: string;
  current: boolean;
  first: boolean;
  last: boolean;
  onFocus: (position: LatLng) => void;
  passed: boolean;
  rowRef?: React.Ref<HTMLLIElement>;
  stop: TimelineStop;
  textColor: string;
};

// useTimelineStops rebuilds a fresh stops array (same values) on every "now" tick and live-time refresh, so
// compare values and re-render only rows whose displayed data changed. The name is a stable string child,
// so a time-only re-render doesn't restart the row's marquee.
function stopRowEqual(prev: StopRowProps, next: StopRowProps): boolean {
  return (
    prev.color === next.color &&
    prev.textColor === next.textColor &&
    prev.passed === next.passed &&
    prev.current === next.current &&
    prev.first === next.first &&
    prev.last === next.last &&
    prev.stop.name === next.stop.name &&
    prev.stop.skipped === next.stop.skipped &&
    prev.stop.platform === next.stop.platform &&
    prev.stop.scheduledPlatform === next.stop.scheduledPlatform &&
    prev.stop.wheelchairBoarding === next.stop.wheelchairBoarding &&
    prev.stop.position?.lat === next.stop.position?.lat &&
    prev.stop.position?.lng === next.stop.position?.lng &&
    prev.stop.scheduled === next.stop.scheduled &&
    prev.stop.estimatedTt === next.stop.estimatedTt &&
    prev.stop.estimatedPtv === next.stop.estimatedPtv
  );
}

const StopRow = React.memo(function StopRow({
  stop,
  color,
  textColor,
  passed,
  current,
  first,
  last,
  onFocus,
  rowRef,
}: StopRowProps) {
  // Built here rather than passed as a per-row closure, so the memo above sees stable props.
  const handleClick = () => {
    if (stop.position) onFocus(stop.position);
  };
  // Each stop's line and marker is one colour: grey once passed, the route colour at/ahead. The half-grey
  // segment between the last passed stop and the current one is the one being travelled.
  const lineColor = passed ? PASSED_STOP_COLOR : color;

  // Universal measure x (PTV MSG p.165/167): the x-height of the timeline label text. The CSS `ex` unit is
  // exactly that, so with `text-xs` on the marker column, 1ex = x (Montserrat text-xs → x ≈ 6.2px).
  const X = "1ex";

  // An express pass-through: drawn like a served stop but in the inactive colour, with no times (see
  // useTimelineStops).
  const skipped = !!stop.skipped;
  // Interactive only with a position to focus the map on: skipped and PTV-fallback stops (no GTFS coords) are
  // inert.
  const interactive = !skipped && !!stop.position;

  // A tapped row keeps its `focus:bg-focus` fill (role="button" with a tab stop), so the label scrolls its
  // name like the current stop's, making a long name readable once picked. State rather than a :focus rule
  // because the marquee's always-on mode is a prop, and :hover scrolling never fires on touch.
  const [rowFocused, setRowFocused] = React.useState(false);

  return (
    <li
      aria-current={current ? "true" : undefined}
      // px-2 aligns with the padded header; the fill spans the bled (-mx-2) <ol>. One list row tall, but no py:
      // the centre line is two flex-1 segments that must run edge to edge.
      className={`group flex min-h-(--list-row-h) items-stretch gap-2 rounded px-2 ${
        interactive
          ? "cursor-pointer hover:bg-hover focus:bg-focus"
          : "cursor-default"
      }`}
      onBlur={interactive ? () => setRowFocused(false) : undefined}
      onClick={interactive ? handleClick : undefined}
      onFocus={interactive ? () => setRowFocused(true) : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleClick();
              }
            }
          : undefined
      }
      ref={rowRef}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
    >
      {/* Centre line (PTV MSG p.165): two flex-1 segments meet at the stop, each in its line colour, so the line
          runs continuously at any row height. Middle stops get a tick toward the label, termini a flat cap.
          `text-xs` makes `ex` resolve to the label x-height. */}
      <div
        className="relative flex flex-none flex-col items-center text-xs"
        style={{ width: `calc(${X} * 7 / 3)` }}
      >
        <span
          className="flex-1"
          style={{
            width: X,
            backgroundColor: first ? "transparent" : lineColor,
          }}
        />
        <span
          className="flex-1"
          style={{
            width: X,
            backgroundColor: last ? "transparent" : lineColor,
          }}
        />
        {first || last ? (
          // Terminus cap: fills the marker column (left:0/right:0) so it's exactly symmetric about the line, 2/3·x
          // past each edge, avoiding the sub-pixel skew of a translateX centre.
          <span
            className="absolute"
            style={{
              top: "50%",
              left: 0,
              right: 0,
              height: X,
              transform: "translateY(-50%)",
              backgroundColor: lineColor,
            }}
          />
        ) : (
          // Station tick: thickness x, reaching 2/3·x past the line's right edge.
          !skipped && (
            <span
              className="absolute"
              style={{
                top: "50%",
                left: `calc(50% + ${X} / 2)`,
                width: `calc(${X} * 2 / 3)`,
                height: X,
                transform: "translateY(-50%)",
                backgroundColor: lineColor,
              }}
            />
          )
        )}
      </div>
      <div
        className={`flex min-w-0 flex-1 items-center gap-2 ${skipped ? "text-inactive" : passed ? "text-scheduled" : ""}`}
      >
        <span
          className="flex min-w-0 px-1 py-0.25 -mx-1 -my-0.25"
          style={{
            backgroundColor: current ? color : "transparent",
            color: current ? textColor : "inherit",
          }}
        >
          <Marquee
            auto={current || rowFocused}
            className={`min-w-0 text-sm font-semibold compact:text-xs ${skipped ? "text-inactive" : ""}`}
          >
            {/* A single string child (not `{name}{" "}`, a fresh array each render), so the marquee doesn't
                restart on time-only re-renders. */}
            {`${formatStopName(stop.name)} `}
          </Marquee>
        </span>
        {/* A skipped station still shows its accessibility; StopTimes self-hides with no times. */}
        {!skipped && (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {stop.wheelchairBoarding === WheelchairBoarding.Accessible && (
              <Icon icon={Accessibility} label="Accessible" />
            )}
            {stop.platform &&
              (() => {
                const changed =
                  !!stop.scheduledPlatform &&
                  stop.platform !== stop.scheduledPlatform;
                return (
                  <Badge
                    title={
                      changed
                        ? `Platform changed from ${stop.scheduledPlatform} to ${stop.platform}`
                        : `Platform ${stop.platform}`
                    }
                    variant={changed ? "alert" : "default"}
                  >
                    {stop.platform}
                  </Badge>
                );
              })()}
            <StopTimes
              estimatedPtv={stop.estimatedPtv}
              estimatedTt={stop.estimatedTt}
              passed={passed}
              scheduled={stop.scheduled}
            />
          </div>
        )}
      </div>
    </li>
  );
}, stopRowEqual);

export const StopTimeline = React.memo(function StopTimeline({
  bare,
  stops,
  hasTimes,
  loading,
  focusKey,
  color,
  currentStopId,
  textColor,
  onFocus,
}: {
  bare?: boolean;
  color: string;
  /** The stop the marker is heading for (the sweep's `nextStopNo`, bridged to GTFS). When present it decides
   *  the current stop outright: the marker's leg runs off the captured plan plus drift correction, while the
   *  estimate scan reads per-stop estimates where a board sighting overrides the plan. Across 38 trams at one
   *  instant the two agreed only 39% of the time. Absent with no sweep behind it (every other mode, an
   *  unplaced tram). */
  currentStopId?: string | null;
  focusKey: string; // changes with the selection → re-scroll to current
  hasTimes: boolean; // true for a live run (times + progress), false for a route
  loading: boolean;
  onFocus: (position: LatLng) => void;
  stops: TimelineStop[];
  textColor: string;
}) {
  const listRef = React.useRef<HTMLOListElement | null>(null);
  const currentRef = React.useRef<HTMLLIElement | null>(null);

  // Ticked, so render stays pure and the current stop advances.
  const now = useNow(15_000);

  // TramTracker follows the physical tram, so the next stop it still predicts is a live progress marker,
  // better than the time heuristic for an early or late tram. "Still predicts" must be tested: the sweep keeps
  // a run's estimates after the tram has passed (see TramSighting.estimates), so the first estimate would
  // put the marker back at the run's first stop. -1 when no stop has a live TramTracker estimate.
  const firstTt = React.useMemo(() => {
    if (!hasTimes) return -1;
    // The marker's own next stop decides it where we have one (see currentStopId).
    if (currentStopId) {
      const index = stops.findIndex((s) => s.stopId === currentStopId);
      if (index >= 0) return index;
    }
    return stops.findIndex(
      (s) => s.estimatedTt != null && new Date(s.estimatedTt).getTime() >= now,
    );
  }, [stops, hasTimes, now, currentStopId]);
  // The current stop is the first the vehicle hasn't reached: (last passed stop) + 1 rather than the first
  // stop ≥ now, because an early-running vehicle's just-passed stops have no estimate and fall back to their
  // still-future scheduled time. all reached → stops.length; nothing passed → 0 (see originPending).
  const firstColor = React.useMemo(() => {
    if (!hasTimes) return 0; // a route: nothing passed, whole line coloured
    if (firstTt >= 0) return firstTt;
    let lastPassed = -1;
    for (let i = 0; i < stops.length; i++) {
      const t = stops[i].estimated ?? stops[i].utcAnchor;
      if (t && new Date(t).getTime() < now) lastPassed = i;
    }
    return lastPassed + 1;
  }, [stops, hasTimes, firstTt, now]);
  // The highlighted current stop and scroll target; -1 for a route or a finished run. A trip departing later
  // has firstColor 0 with every stop ahead, so its origin only counts once now reaches it, unless TramTracker
  // predicts the tram at the origin now.
  const originTime = stops[0]?.estimated ?? stops[0]?.utcAnchor;
  const originPending =
    firstTt < 0 &&
    firstColor === 0 &&
    (!originTime || new Date(originTime).getTime() > now);
  // An express pass-through can't be current: advance to the next served stop.
  const currentIndex = React.useMemo(() => {
    let idx =
      hasTimes && firstColor < stops.length && !originPending ? firstColor : -1;
    while (idx >= 0 && idx < stops.length && stops[idx].skipped) idx++;
    return idx >= stops.length ? -1 : idx;
  }, [hasTimes, firstColor, originPending, stops]);

  // Follow mode (see SelectedContext): keep the current stop scrolled into view.
  const { autoFocus, setAutoFocus, focusNonce } =
    React.useContext(SelectedContext);
  // A tapped row (focused on the map without changing the selection) stays centred through the sheet's
  // full→mid collapse instead of the current stop. Cleared on a user scroll or a new selection.
  const tappedRef = React.useRef<HTMLElement | null>(null);
  // offsetTop is relative to the (position:relative) <ol>, so it's a multiple of the row height;
  // scrollIntoView({block:"center"}) leaves a half-row offset on an even count and scrolls ancestors.
  const centerEl = React.useCallback((el: HTMLElement, smooth = false) => {
    const list = listRef.current;
    if (!list) return;
    const rowH = el.offsetHeight || 1;
    const rowsAbove = Math.max(
      0,
      Math.round((list.clientHeight / rowH - 1) / 2),
    );
    const top = Math.max(0, el.offsetTop - rowsAbove * rowH);
    // Smooth only for a tap. Follow and resize re-centres stay instant so they don't lag the advancing stop or
    // the sheet's height animation.
    if (smooth) list.scrollTo({ top, behavior: "smooth" });
    else list.scrollTop = top;
  }, []);
  const scrollToCurrent = React.useCallback(
    (smooth = false) => {
      if (currentRef.current && currentIndex >= 0)
        centerEl(currentRef.current, smooth);
    },
    [centerEl, currentIndex],
  );

  // Keep the current stop centred while follow is on: re-centres when it advances, on Focus (focusNonce), a new
  // selection (focusKey), or a resize (the panel settles its height after selection, so the first scroll
  // would use a stale clientHeight). None of these change on a user scroll, which turns follow off.
  const last = React.useRef({ idx: -1, nonce: -1, key: "", size: "" });
  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || currentIndex < 0) return;
    const size = `${list.clientHeight}:${list.scrollHeight}`;
    const prev = last.current;
    // A fresh mount (a tab switch, a new selection) centres once regardless of follow state: `autoFocus` is shared
    // and stays off after an earlier scroll, so switching back would land at the top.
    const firstRun = prev.idx === -1;
    const changed =
      prev.idx !== currentIndex ||
      prev.nonce !== focusNonce ||
      prev.key !== focusKey ||
      prev.size !== size;
    // Animate only a re-centre of the same trip at the same size; a new selection, first mount or a height
    // settle snaps.
    const smooth = !firstRun && prev.key === focusKey && prev.size === size;
    last.current = {
      idx: currentIndex,
      nonce: focusNonce,
      key: focusKey,
      size,
    };
    if (prev.key !== focusKey || autoFocus) tappedRef.current = null;
    if ((autoFocus || firstRun) && changed && !tappedRef.current)
      scrollToCurrent(smooth);
  });

  // The mobile sheet resizes by CSS height animation (no React commit), so observe the list and re-centre on
  // resize while follow is on. Setting scrollTop doesn't change the observed size, so no observer loop.
  React.useEffect(() => {
    const list = listRef.current;
    // `loading` re-subscribes once the <ol> mounts (it's behind the spinner, so listRef starts null).
    if (!list || loading) return;
    const ro = new ResizeObserver(() => {
      if (tappedRef.current) centerEl(tappedRef.current);
      else if (autoFocus) scrollToCurrent();
    });
    ro.observe(list);
    return () => ro.disconnect();
  }, [autoFocus, scrollToCurrent, centerEl, loading]);

  return (
    // The <ol> is the scroll region, so the Stops heading stays fixed.
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Only while there's nothing to show; stops render while a live overlay (run pattern, TramTracker) is
          still landing, and the source badge says so. */}
      {loading && stops.length === 0 ? (
        <div className="flex list-placeholder items-center justify-center">
          <Loader2 className="animate-spin" />
        </div>
      ) : (
        <ol
          className="relative -mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
          data-snap-list
          // A tapped row becomes the centred one: its onFocus pans the map and drops the sheet to mid, and this
          // anchors the list to it through the resize. Delegated, to get the <li> without a per-row ref.
          onClick={(e) => {
            const li = (e.target as HTMLElement).closest("li");
            if (
              li?.getAttribute("role") === "button" &&
              listRef.current?.contains(li)
            ) {
              tappedRef.current = li;
              centerEl(li, true);
            }
          }}
          // A user scroll exits follow and forgets a tapped stop.
          onTouchMove={() => {
            tappedRef.current = null;
            setAutoFocus(false);
          }}
          onWheel={() => {
            tappedRef.current = null;
            setAutoFocus(false);
          }}
          ref={listRef}
          style={bare ? { paddingBottom: "8px" } : undefined}
        >
          {stops.map((s, i) => (
            <StopRow
              color={color}
              current={i === currentIndex}
              first={i === 0}
              key={s.key}
              last={i === stops.length - 1}
              onFocus={onFocus}
              passed={hasTimes && i < firstColor}
              rowRef={i === currentIndex ? currentRef : undefined}
              stop={s}
              textColor={textColor}
            />
          ))}
        </ol>
      )}
    </div>
  );
});
