import { WheelchairBoarding } from "@/types/gtfs";
import { Loader2 } from "lucide-react";
import React from "react";
import { Marquee } from "../components/Marquee";
import { COLORS, MAP, STROKE } from "../constants";
import { AccessibleIcon } from "./AccessibleIcon";
import { PASSED_STOP_COLOR } from "./format";
import { StopTimes } from "./StopTimes";
import { LatLng, TimelineStop } from "./types";
import { formatStopName } from "../util";

function StopRow({
  stop,
  color,
  passed,
  current,
  first,
  last,
  onSelect: onClick,
  rowRef,
}: {
  stop: TimelineStop;
  color: string;
  passed: boolean;
  current: boolean;
  first: boolean;
  last: boolean;
  onSelect: () => void;
  rowRef?: React.Ref<HTMLLIElement>;
}) {
  // The rail above the dot is "travelled" once the tram is at/past this stop; the rail below
  // only once this stop is behind it. The dot is grey once passed, route-coloured otherwise.
  const railAbove = passed || current ? PASSED_STOP_COLOR : color;
  const railBelow = passed ? PASSED_STOP_COLOR : color;

  // Hollow stop circle (PTV MSG p.167): white fill of diameter x with a 1/3 x ring; the connecting
  // rail above/below uses the route line stroke (STROKE.route). Column is the widest of the two.
  const dotSize = MAP.stroke.stop.fill + 2 * MAP.stroke.stop.ring;

  return (
    <li
      // px-2 aligns with the padded header; the row fill spans full-width because the <ol> is
      // bled past the container p-2 (-mx-2 there). Fixed height keeps every row identical
      // regardless of a live row's extra time/icon content.
      className="group flex h-6 cursor-pointer items-stretch gap-2 rounded px-2 hover:bg-hover focus:bg-focus"
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      onClick={onClick}
      ref={rowRef}
      role="button"
      tabIndex={0}
    >
      {/* Dot rail: two flex-1 segments fill above/below a vertically-centred dot, so the line
          runs continuously through the dots and stays centred at any row height. The connecting
          rail matches the route line stroke (STROKE.route); the column is as wide as the dot. */}
      <div className="flex flex-none flex-col items-center" style={{ width: dotSize }}>
        <span
          className="flex-1"
          style={{ width: STROKE.route, backgroundColor: first ? "transparent" : railAbove }}
        />
        {/* border-box means the border sits inside, so size = fill + 2·ring. Negative margins let
            the rails run a ring's-width behind the circle (drawn on top via z-index) so the straight
            rail meets the round dot with no notch/gap; the dot's opaque circle still covers the overlap. */}
        <span
          className="relative shrink-0 rounded-full"
          style={{
            width: dotSize,
            height: dotSize,
            marginTop: -MAP.stroke.stop.ring,
            marginBottom: -MAP.stroke.stop.ring,
            borderWidth: MAP.stroke.stop.ring,
            borderStyle: "solid",
            borderColor: railBelow,
            backgroundColor: COLORS.white,
          }}
        />
        <span
          className="flex-1"
          style={{ width: STROKE.route, backgroundColor: last ? "transparent" : railBelow }}
        />
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Marquee
          className={`min-w-0 flex-1 text-xs ${
            current ? "font-semibold text-emerald-300" : passed ? "text-zinc-500" : "text-zinc-200"
          }`}
        >
          {formatStopName(stop.name)}
        </Marquee>
        {/* Right-justified with the time, and only when accessible (absent = not accessible or
            unknown) — same treatment as the departures board's per-vehicle icon. */}
        {stop.wheelchairBoarding === WheelchairBoarding.Accessible && <AccessibleIcon />}
        <StopTimes scheduled={stop.scheduled} estimatedTt={stop.estimatedTt} estimatedPtv={stop.estimatedPtv} />
      </div>
    </li>
  );
}

export const StopTimeline = React.memo(function StopTimeline({
  stops,
  hasTimes,
  loading,
  focusKey,
  color,
  onFocus,
}: {
  stops: TimelineStop[];
  hasTimes: boolean; // true for a live run (times + progress), false for a route
  loading: boolean;
  focusKey: string; // changes when the selection changes → re-scroll to current
  color: string;
  onFocus: (position: LatLng) => void;
}) {
  const listRef = React.useRef<HTMLOListElement | null>(null);
  const currentRef = React.useRef<HTMLLIElement | null>(null);

  // "now" lives in state (ticked by an interval) so render stays pure — the
  // current stop advances as time passes without calling Date.now() in render.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // Stop closest to the current time = where the tram is right now.
  // Uses minimum |time - now| so: past-all → last stop, future-all → first
  // stop, in-between → whichever end of the current segment is nearer.
  const currentIndex = React.useMemo(() => {
    if (!hasTimes || stops.length === 0) return -1;
    let best = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < stops.length; i++) {
      const t = stops[i].estimated ?? stops[i].utcAnchor;
      if (!t) continue;
      const diff = Math.abs(new Date(t).getTime() - now);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    }
    return best;
  }, [stops, hasTimes, now]);

  // Scroll the current stop into view synchronously on the first render after
  // data lands for this focusKey, before the browser paints (no visible jump).
  // Runs unconditionally (Rules of Hooks); the guard inside handles skipping.
  const lastScrolledKey = React.useRef<string | null>(null);
  const lastScrolledList = React.useRef<HTMLOListElement | null>(null);
  // No dependency array — runs after every render. Guards handle the logic:
  // 1. skip until there is a valid current stop
  // 2. skip if both focusKey AND the <ol> element are unchanged — this
  //    deliberately re-scrolls when the <ol> is a new DOM node (StrictMode
  //    double-invoke, or re-mount after a deselect) even if focusKey is the
  //    same, because the new element starts at scrollTop = 0.
  // 3. skip (without committing) while the refs aren't in the DOM yet so the
  //    next render automatically retries.
  React.useLayoutEffect(() => {
    if (currentIndex < 0) return;
    const list = listRef.current;
    const el = currentRef.current;
    if (!list || !el) return;
    if (focusKey === lastScrolledKey.current && list === lastScrolledList.current) return;
    lastScrolledKey.current = focusKey;
    lastScrolledList.current = list;
    el.scrollIntoView({ block: "center" });
  });

  return (
    // Fill the section so the <ol> is the scroll region — the Stops heading above stays fixed.
    <div className="flex min-h-0 flex-1 flex-col">
      {loading ? (
        <div className="flex h-20 items-center justify-center">
          <Loader2 className="animate-spin text-ptv-light-warm-grey" />
        </div>
      ) : (
        <ol ref={listRef} className="relative -mx-2 min-h-0 flex-1 overflow-y-auto pr-1">
          {stops.map((s, i) => (
            <StopRow
              key={s.key}
              stop={s}
              color={color}
              passed={hasTimes && (currentIndex === -1 || i < currentIndex)}
              current={hasTimes && i === currentIndex}
              first={i === 0}
              last={i === stops.length - 1}
              onSelect={() => s.position && onFocus(s.position)}
              rowRef={hasTimes && i === currentIndex ? currentRef : undefined}
            />
          ))}
        </ol>
      )}
    </div>
  );
});
