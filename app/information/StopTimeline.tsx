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

// Times are compared as INSTANTS, not rounded to the displayed minute.
//
// This used to round both sides to the minute, on the grounds that the rows show HH:MM so a stop whose
// minute matches "now" still reads as current. It measured worse. Judged against where trams actually
// were (their reported GTFS-R position projected onto the run's stops, 12,125 judgements over two hours
// of PM peak), picking the current stop by minute agreed with reality 37.2% of the time against 50.6%
// for exact instants, and lagged by a mean 0.62 stops against 0.27. In the window just after a stop it
// was 25.1% against 41.7% — the grace period holds the highlight on a stop the tram has already left.
//
// It also matters for consistency: the marker leaves a stop at that stop's stated time (see legProgress),
// so a rounded comparison left the timeline highlighting a stop the map had the tram a full spacing past.
//
// Both rules still lag slightly, and some of that is the metric: a tram STANDING at a stop counts as
// past it in the ground truth above, while either rule calls it current. The ranking is unaffected.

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

// Re-render a row only when something it renders changes — name, highlight/progress state, colour,
// accessibility, or its times. useTimelineStops rebuilds a fresh stops array (new objects, same values)
// on every "now" tick and live-time refresh, so this value comparison skips those no-op rebuilds: only
// a row whose displayed data actually changed re-renders. A time-only change re-renders just that one
// row so its StopTimes updates live — and because the name is passed as a stable string child (not a
// fresh array), the row's auto-scrolling marquee doesn't restart on those time-only re-renders.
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
  // Built here rather than passed as a per-row closure so the memo above sees stable props (onFocus is a
  // stable callback; the stop's position drives the target and is compared in stopRowEqual).
  const handleClick = () => {
    if (stop.position) onFocus(stop.position);
  };
  // Each stop's whole line + marker is one colour: grey once passed (behind the vehicle), the route
  // colour at/ahead of it (so the current stop is fully coloured). A half grey / half route-colour
  // segment therefore appears naturally between the last passed stop and the current one — the
  // segment the vehicle is travelling.
  const lineColor = passed ? PASSED_STOP_COLOR : color;

  // Universal measure x (PTV MSG p.165/167) = the height of a lowercase "x" in the timeline label
  // text (text-xs). The CSS `ex` unit is exactly that — the x-height of the element's font — so with
  // `text-xs` on the marker column below, 1ex = x (Montserrat text-xs → x ≈ 6.2px). Every marker/line
  // size is expressed in x, replacing the STROKE.route we used before.
  const X = "1ex";

  // A station the trip passes without stopping (express run): rendered exactly like a served stop
  // (tick, name, accessibility) but in the inactive colour and with no times — see useTimelineStops.
  const skipped = !!stop.skipped;
  // A row is only interactive if tapping it does something — i.e. it has a position to focus the map on.
  // Skipped stops and PTV-fallback stops (no GTFS coords, so no stop to go to) are inert.
  const interactive = !skipped && !!stop.position;

  // The row keeps the darker `focus:bg-focus` fill after a tap/click (it's a role="button" with a tab
  // stop, so clicking focuses it) — there's no separate selected state. Mirror that into the label:
  // the focused row scrolls its name like the current stop's does, so a name too long for the row can
  // actually be read once you've picked it. Tracked as state rather than a :focus CSS rule because the
  // marquee's always-on mode is a prop on Marquee, and because :hover-driven scrolling never fires on
  // touch — which is exactly where tapping a row is the only way to reveal the rest of the name.
  const [rowFocused, setRowFocused] = React.useState(false);

  return (
    <li
      aria-current={current ? "true" : undefined}
      // px-2 aligns with the padded header; the row fill spans full-width because the <ol> is
      // bled past the container p-2 (-mx-2 there). Fixed height keeps every row identical
      // regardless of a live row's extra time/icon content. A skipped station isn't selectable
      // (the trip doesn't stop there), so its row is non-interactive.
      // min-h-8 (mobile) / compact:min-h-6 (desktop), matching every list row — but NO py here: the centre
      // line is two flex-1 segments that must run edge-to-edge, so vertical padding would break it.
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
      {/* Vertical centre line (PTV MSG p.165): two flex-1 rail segments meet at the stop, each in the
          stop's line colour, so the line runs continuously and stays centred at any row height. Middle
          stops get a perpendicular tick toward the label; the first/last (termini) get a flat cap
          across the line's end. `text-xs` sets the font so `ex` (= x) resolves to the label x-height. */}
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
          // Terminus cap: a flat line perpendicular to the route, capping its end. It fills the marker
          // column (left:0/right:0) so it's exactly symmetric about the centred line — 2/3·x past each
          // edge (the column is line + 2/3·x each side), with its right edge aligned to the stop ticks.
          // Filling the column avoids the sub-pixel skew a translateX centre would introduce.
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
          // Station tick: thickness x, reach 2/3·x past the line's right edge toward the label. A
          // skipped (pass-through) station keeps the tick but draws it in the inactive colour.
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
            {/* Single string child (not `{name}{" "}`, which is a fresh array each render): keeps the
                marquee's overflow effect from re-firing — and restarting — on time-only re-renders. */}
            {`${formatStopName(stop.name)} `}
          </Marquee>
        </span>
        {/* Icon + times pinned right (ml-auto), rendered the same as a served stop — a skipped station
            still shows its accessibility, and StopTimes self-hides since it has no times. */}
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
  /** The stop the MARKER is heading for, as a GTFS stop id — the sweep's own `nextStopNo`, bridged.
   *
   *  When present it decides the current stop outright, because the alternative is two surfaces reading
   *  two clocks: the marker's leg comes off the captured plan plus its drift correction (offsetMs), while
   *  the estimate scan below reads the accumulated per-stop estimates, where a board sighting overrides
   *  the plan's time and no drift is applied. Measured at one instant across 38 trams those two agreed on
   *  the current stop only 39% of the time — and the minute rounding this replaced had been hiding the
   *  mismatch rather than fixing it (66% agreement, bought by blurring both sides to the same minute).
   *
   *  Absent for anything with no sweep behind it — every other mode, and a tram the sweep hasn't placed —
   *  where the estimate scan stands. */
  currentStopId?: string | null;
  focusKey: string; // changes when the selection changes → re-scroll to current
  hasTimes: boolean; // true for a live run (times + progress), false for a route
  loading: boolean;
  onFocus: (position: LatLng) => void;
  stops: TimelineStop[];
  textColor: string;
}) {
  const listRef = React.useRef<HTMLOListElement | null>(null);
  const currentRef = React.useRef<HTMLLIElement | null>(null);

  // The app clock, ticked, so render stays pure and the current stop advances as time passes.
  const now = useNow(15_000);

  // The current stop = the first the vehicle hasn't reached; earlier stops are passed. So the
  // grey→route-colour split sits at the current stop, and the half grey/half colour segment falls on
  // the segment being travelled. Computed as (last passed stop) + 1 rather than "first stop ≥ now":
  // an early-running vehicle has live estimates for stops ahead that are already before now, but the
  // stops it just passed have no live estimate and fall back to their (still-future) scheduled time —
  // so scanning for the first "≥ now" would wrongly stop there. Any stop already before now is passed,
  // which advances the marker past those. Compared as instants (see the note at the top); all reached →
  // firstColor = length (whole run passed); nothing passed → 0 (handled by originPending below).
  // TramTracker follows the physical tram, so the next stop it still predicts is a direct, live progress
  // marker — better than the time heuristic, which misfires on an early or late running tram.
  //
  // "Still predicts" is the operative part, and it has to be tested rather than assumed. The per-tram
  // query only returns stops ahead, so the first stop carrying an estimate used to BE the next stop; the
  // sweep now accumulates a run's estimates instead, keeping the last thing TramTracker said about a stop
  // after the tram has passed it (see TramSighting.estimates). Under the old rule that put the marker
  // back at the FIRST stop of the run, where the earliest surviving estimate is, and the whole line read
  // as unstarted. So: the next stop is the first whose TramTracker estimate has not already gone by.
  //
  // Compared as instants, like the heuristic below. -1 when no stop has a live TramTracker estimate.
  const firstTt = React.useMemo(() => {
    if (!hasTimes) return -1;
    // The marker's own next stop decides it where we have one — see currentStopId.
    if (currentStopId) {
      const index = stops.findIndex((s) => s.stopId === currentStopId);
      if (index >= 0) return index;
    }
    return stops.findIndex(
      (s) => s.estimatedTt != null && new Date(s.estimatedTt).getTime() >= now,
    );
  }, [stops, hasTimes, now, currentStopId]);
  const firstColor = React.useMemo(() => {
    if (!hasTimes) return 0; // a route (no times) → nothing passed, whole line coloured
    if (firstTt >= 0) return firstTt; // TramTracker: current stop = first stop it still predicts
    let lastPassed = -1;
    for (let i = 0; i < stops.length; i++) {
      const t = stops[i].estimated ?? stops[i].utcAnchor;
      if (t && new Date(t).getTime() < now) lastPassed = i;
    }
    return lastPassed + 1;
  }, [stops, hasTimes, firstTt, now]);
  // The highlighted (emerald) current stop + scroll target; -1 for a route or a finished run.
  // Edge case: a trip scheduled in the future (e.g. departing in an hour) has firstColor === 0 with
  // every stop still ahead — flagging its origin as the "next stop" is wrong, nothing is en route yet.
  // So the origin only counts as current once the present has actually reached it (now ≥ its time);
  // later stops are unaffected, since reaching one means the trip has already departed.
  // ...but TramTracker overrides this: a live per-tram prediction at the origin means the tram really
  // is there now, so highlight it regardless of the predicted time (the guard is only for a
  // schedule-only future trip that isn't actually en route yet).
  const originTime = stops[0]?.estimated ?? stops[0]?.utcAnchor;
  const originPending =
    firstTt < 0 &&
    firstColor === 0 &&
    (!originTime || new Date(originTime).getTime() > now);
  // A skipped station (express pass-through) can never be the "current" stop — advance to the next
  // served stop so the emerald highlight + scroll target land on a real stop.
  const currentIndex = React.useMemo(() => {
    let idx =
      hasTimes && firstColor < stops.length && !originPending ? firstColor : -1;
    while (idx >= 0 && idx < stops.length && stops[idx].skipped) idx++;
    return idx >= stops.length ? -1 : idx;
  }, [hasTimes, firstColor, originPending, stops]);

  // Follow mode (see SelectedContext): keep the current stop scrolled into view while it's on.
  const { autoFocus, setAutoFocus, focusNonce } =
    React.useContext(SelectedContext);
  // A manually-tapped stop row to keep centred — set when the user taps a row (which focuses it on the
  // map without changing the selection), so the list stays anchored to THAT stop through the sheet's
  // full→mid collapse, instead of the current stop. Cleared on a user scroll or a new selection.
  const tappedRef = React.useRef<HTMLElement | null>(null);
  // Row-aligned centring of an element in the list. offsetTop is relative to the (position:relative) <ol>,
  // so it's a clean multiple of the row height; scrollIntoView({block:"center"}) leaves a half-row offset
  // on an even row count and also scrolls ancestor containers.
  const centerEl = React.useCallback((el: HTMLElement, smooth = false) => {
    const list = listRef.current;
    if (!list) return;
    const rowH = el.offsetHeight || 1;
    const rowsAbove = Math.max(
      0,
      Math.round((list.clientHeight / rowH - 1) / 2),
    );
    const top = Math.max(0, el.offsetTop - rowsAbove * rowH);
    // Smooth only for a user tapping a stop. Follow-mode and resize re-centres stay instant so they track
    // the advancing current stop / the sheet's own height animation without visibly lagging behind it.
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

  // Keep the current stop centred while follow is on. Re-centres on: the current stop advancing
  // (currentIndex), the Focus button re-arming (focusNonce), a new selection (focusKey), or the list
  // resizing — the panel/sheet settles to its height asynchronously after selection, and without this
  // the very first scroll lands against a stale clientHeight and the current stop ends up off-centre.
  // Runs every commit and only scrolls when one of those changed, so it never fights a user scroll
  // (which turns follow off via onWheel/onTouchMove; clientHeight/scrollHeight change only on layout).
  const last = React.useRef({ idx: -1, nonce: -1, key: "", size: "" });
  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || currentIndex < 0) return;
    const size = `${list.clientHeight}:${list.scrollHeight}`;
    const prev = last.current;
    // A fresh mount (switching to this tab, or a new selection) has no scroll position to preserve, so
    // centre once regardless of follow state. `autoFocus` is shared and stays off after the user scrolled
    // this list earlier; without this, switching away and back would land at the top instead of centring.
    const firstRun = prev.idx === -1;
    const changed =
      prev.idx !== currentIndex ||
      prev.nonce !== focusNonce ||
      prev.key !== focusKey ||
      prev.size !== size;
    // Animate a re-centre that keeps the SAME trip at the SAME size — i.e. the current stop advanced while
    // following, or Focus was re-armed. A new selection (focusKey), the first mount, or a height settle
    // (size) snaps into place instantly instead.
    const smooth = !firstRun && prev.key === focusKey && prev.size === size;
    last.current = {
      idx: currentIndex,
      nonce: focusNonce,
      key: focusKey,
      size,
    };
    // A new selection (focusKey) or re-armed follow (autoFocus) forgets a manually-tapped stop.
    if (prev.key !== focusKey || autoFocus) tappedRef.current = null;
    if ((autoFocus || firstRun) && changed && !tappedRef.current)
      scrollToCurrent(smooth);
  });

  // The mobile bottom sheet resizes via a CSS height animation (no React commit), so the effect above
  // can't re-run to re-centre. Observe the list itself and re-centre on any resize while follow is on —
  // e.g. dragging the sheet full→mid keeps the current stop centred. Gated on autoFocus so a user who
  // scrolled away isn't pulled back; setting scrollTop doesn't change the observed size, so no RO loop.
  React.useEffect(() => {
    const list = listRef.current;
    // The `loading` dep re-subscribes once the <ol> mounts (it's behind a loading spinner, so listRef is
    // null on the first runs); scrollToCurrent/autoFocus keep the observer's closure current.
    if (!list || loading) return;
    const ro = new ResizeObserver(() => {
      // A tapped stop stays centred through the resize (e.g. full→mid); otherwise follow the current stop.
      if (tappedRef.current) centerEl(tappedRef.current);
      else if (autoFocus) scrollToCurrent();
    });
    ro.observe(list);
    return () => ro.disconnect();
  }, [autoFocus, scrollToCurrent, centerEl, loading]);

  return (
    // Fill the section so the <ol> is the scroll region — the Stops heading above stays fixed.
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Spinner only while we have nothing to show yet. Once stops are present we render them even if a
          live overlay (run pattern / TramTracker) is still landing — the source badge carries that. */}
      {loading && stops.length === 0 ? (
        <div className="flex list-placeholder items-center justify-center">
          <Loader2 className="animate-spin" />
        </div>
      ) : (
        <ol
          className="relative -mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
          data-snap-list
          // Tapping a stop row makes IT the centred row: the row's onFocus pans the map + drops the sheet
          // to mid, and this anchors the list to that row so it lands centred and stays so through the
          // resize. Delegated here to get the tapped <li> (role="button" = a real, non-skipped stop)
          // without a per-row ref.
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
          // A user scroll exits follow AND forgets a tapped stop, so we stop yanking the list back.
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
