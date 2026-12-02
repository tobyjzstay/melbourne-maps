import React from "react";
import {
  PANEL_GAP,
  setSheetHalfHeight,
  setSheetHeight,
} from "../hooks/useLayoutMode";

export type Snap = "peek" | "half" | "full";

// Leaves the map peeking above.
const MAX_FRACTION = 0.92;

// Px a press must travel to count as a drag rather than a tap on a row.
const DRAG_THRESHOLD = 6;

// Shared by the sheet's height and anything riding its top edge (`aside`), so they can't drift apart.
const SETTLE = "260ms cubic-bezier(0.32, 0.72, 0, 1)";

// Arbitrates a drag-anywhere gesture against an inner list: while the list can still scroll it wins;
// at its edge the drag moves the sheet. Stops before `within` (the sheet body, which never scrolls).
function findScroller(
  from: HTMLElement | null,
  within: HTMLElement | null,
): HTMLElement | null {
  for (let el = from; el && el !== within; el = el.parentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight)
      return el;
  }
  return null;
}

// The overflowing tab bar. `touch-action:none` disables native panning across the sheet, so a
// horizontal drag over one is scrolled by hand (see onMove).
function findHScroller(
  from: HTMLElement | null,
  within: HTMLElement | null,
): HTMLElement | null {
  for (let el = from; el && el !== within; el = el.parentElement) {
    const ox = getComputedStyle(el).overflowX;
    if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth)
      return el;
  }
  return null;
}

// The mobile drag-up sheet. Snap heights are measured from the content:
//     peek: up to its [data-snap="peek"] marker (the header)
//     half: the first list's top + `halfExtra` px
//     full: MAX_FRACTION of the viewport, after which the lists scroll
export function BottomSheet({
  snap,
  onSnapChange,
  halfExtra = 180,
  aside,
  contentKey,
  growNonce = 0,
  children,
}: {
  /** Map chrome riding the sheet's top edge, bottom-right (the locate FAB). The sheet owns it because only
   *  it knows where its edge is mid-drag.
   *
   *  It rides only up to the mid snap, and the sheet paints over it (z-20 vs z-10), so mid→full slides the
   *  sheet across it, as Google Maps does, instead of pushing it into the status bar under a dragging
   *  thumb. */
  aside?: React.ReactNode;
  children: React.ReactNode;
  // When it changes (e.g. "filters" vs "details"), the height difference animates even at the same snap.
  contentKey?: string;
  // Bumped while the header's size animates (the Filters toggle row opening). The ResizeObserver can't
  // see it (the body box is pinned to the sheet height), so the effect below re-tracks per frame.
  growNonce?: number;
  halfExtra?: number;
  onSnapChange: (s: Snap) => void;
  snap: Snap;
}) {
  const sheetRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLDivElement>(null);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const asideRef = React.useRef<HTMLDivElement>(null);
  // Cached: apply() runs on every pointermove, and an offsetHeight read between style writes forces a
  // synchronous layout each frame.
  const asideHeight = React.useRef(0);
  const drag = React.useRef<{
    // Decided once per gesture: an upward drag from peek grows the sheet, and re-deciding as it grows would
    // hand the rest of the drag to the list.
    fromPeek: boolean;
    hScroller: HTMLElement | null; // horizontally-scrollable el under the finger (the tab bar), touch only
    // active = vertical drag/scroll chain; hscroll = scrolling `hScroller`; dead = horizontal with nothing
    // to scroll sideways.
    mode: "undecided" | "active" | "hscroll" | "dead";
    scroller: HTMLElement | null; // inner list under the finger (touch only); null → drag the sheet directly
    startX: number;
    startY: number;
    x: number; // last clientX — for scrolling a horizontal scroller (the tab bar) incrementally
    y: number; // last clientY — deltas are consumed incrementally so scroll↔drag can hand off mid-gesture
  } | null>(null);
  const animate = React.useRef(false);
  const [heights, setHeights] = React.useState({
    peek: 200,
    half: 380,
    full: 560,
    handle: 44,
  });

  // Pure, so the settle effect can take a fresh target on a snap change before setHeights re-renders.
  const computeHeights = React.useCallback(() => {
    const body = bodyRef.current;
    if (!body) return null;
    const handleH = handleRef.current?.offsetHeight ?? 44;
    const maxH = window.innerHeight * MAX_FRACTION;
    const top = body.getBoundingClientRect().top;
    // The summary marker's bottom relative to the content top. Rounded so sub-pixel jitter (font reflow,
    // a poll nudging text metrics) never moves the snap.
    const peekEl = body.querySelector<HTMLElement>('[data-snap="peek"]');
    const headerH = Math.round(
      peekEl
        ? peekEl.getBoundingClientRect().bottom - top
        : Math.min(body.scrollHeight, 180),
    );
    const clamp = (h: number) => Math.round(Math.min(handleH + h, maxH));
    // Fixed regardless of content, so fully expanded is the same across selections and tabs.
    const full = Math.round(maxH);
    // The first [data-snap-list]'s top + a fixed `halfExtra` (~5 rows, see ResponsiveLayout), so mid shows
    // whole rows and never resizes on a tab switch. Falls back to the header with no [data-snap="sections"]
    // marker (the filters view).
    const sectionsEl = body.querySelector<HTMLElement>(
      '[data-snap="sections"]',
    );
    let midBase = headerH;
    if (sectionsEl) {
      const listEl = sectionsEl.querySelector<HTMLElement>("[data-snap-list]");
      midBase = listEl
        ? Math.round(listEl.getBoundingClientRect().top - top)
        : Math.round(sectionsEl.getBoundingClientRect().top - top);
    }
    const half = Math.min(clamp(midBase + halfExtra), full);
    const peek = Math.min(clamp(headerH), half);
    return { peek, half, full, handle: handleH };
  }, [halfExtra]);

  const measure = React.useCallback(() => {
    const next = computeHeights();
    if (!next) return;
    // Published during the layout-effect pass, before paint, so a fit fired in the same interaction
    // (deferred one frame) reads this view's mid height. getFitPadding (useLayoutMode) reads it.
    setSheetHalfHeight(next.half);
    // measure re-runs on background re-renders (vehicle polls) that mustn't trigger a re-render.
    setHeights((prev) =>
      prev.peek === next.peek &&
      prev.half === next.half &&
      prev.full === next.full &&
      prev.handle === next.handle
        ? prev
        : next,
    );
  }, [computeHeights]);

  // When half has clamped to full they are the same sheet, so say `full`. A tall header can do it (a
  // vehicle on a 440px phone: 406px against a 405px max), and then dragging up did nothing and every
  // focus re-raised it to the snap it was at.
  React.useEffect(() => {
    if (snap === "half" && heights.half >= heights.full) onSnapChange("full");
  }, [snap, heights.half, heights.full, onSnapChange]);

  // Re-measure when the content changes (selection, tab switch) or the header reflows (font load).
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(body);
    return () => ro.disconnect();
  }, [measure, children]);

  // Off mobile there is no sheet, and a stale value would reserve room at the bottom of every map fit.
  React.useEffect(() => {
    return () => {
      setSheetHalfHeight(null);
      setSheetHeight(null);
    };
  }, []);

  // The header is `select-text`, and on touch a press-drag over selectable text starts a native selection
  // that fires pointercancel and kills the drag. Blocking `selectstart` keeps tap→click on rows working.
  React.useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const block = (e: Event) => e.preventDefault();
    body.addEventListener("selectstart", block);
    return () => body.removeEventListener("selectstart", block);
  }, []);

  // apply() needs it to tell whether the sheet has covered the aside. Declared above the settle effect so
  // it is measured before the first apply().
  React.useLayoutEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    asideHeight.current = el.offsetHeight;
    const ro = new ResizeObserver(() => {
      asideHeight.current = el.offsetHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [aside]);

  const appliedH = React.useRef<number | null>(null);
  // `half` is passed in so a settle aiming at a fresh measurement positions the aside against it too.
  const apply = React.useCallback(
    (h: number, withAnim: boolean, half: number) => {
      const el = sheetRef.current;
      if (!el) return;
      el.style.transition = withAnim ? `height ${SETTLE}` : "none";
      el.style.height = `${h}px`;
      const aside = asideRef.current;
      if (aside) {
        // A gap above the sheet's edge, never above the mid snap's, so mid→full grows the sheet across it.
        aside.style.transition = withAnim ? `bottom ${SETTLE}` : "none";
        aside.style.bottom = `${Math.min(h, half) + PANEL_GAP}px`;
        // Fully behind the sheet: out of the tab order and a11y tree. Not `snap === "full"`: when mid has
        // clamped to the max the control still sits visibly above a fully-open sheet.
        aside.inert = h > Math.min(h, half) + PANEL_GAP + asideHeight.current;
      }
      appliedH.current = h;
    },
    [],
  );

  // Animate when the snap changes (drag, selection) or the view switches (contentKey, e.g. filters ⇄
  // details). A re-measure at the same snap and view (content load, tab switch, a poll) applies instantly,
  // so the sheet never plays a slow collapse/grow for those. Never while dragging.
  const prevSnap = React.useRef(snap);
  const prevContentKey = React.useRef(contentKey);
  React.useLayoutEffect(() => {
    if (!drag.current) {
      const snapChanged = prevSnap.current !== snap;
      const viewChanged = prevContentKey.current !== contentKey;
      // Selecting also swaps the content, so `heights` re-measures a render later; without a fresh
      // measurement the animation targets the stale height and then jumps.
      const fresh = snapChanged ? computeHeights() : null;
      const target = fresh ? fresh[snap] : heights[snap];
      // Settled only (the settle never runs mid-drag), so fits and follows reserve the map visible above
      // the sheet at this snap.
      setSheetHeight(target);
      // When a snap change coincides with a content swap (peek→half on select), the swap's re-render would
      // re-apply the same height with transition:none and kill the animation just started.
      if (target !== appliedH.current) {
        apply(
          target,
          animate.current && (snapChanged || viewChanged),
          fresh ? fresh.half : heights.half,
        );
        // Consumed only once the resize is applied: a view swap's fresh height lands a render after
        // contentKey flips, so `viewChanged` must survive that gap to animate.
        prevContentKey.current = contentKey;
      }
    }
    prevSnap.current = snap;
    animate.current = true;
  }, [snap, heights, apply, computeHeights, contentKey]);

  // The header is animating (Filters toggle row), which the ResizeObserver can't see (the body is pinned
  // to the sheet height). Re-track the sheet to it every frame for a short window so the content below
  // stays anchored; the header's own transition supplies the smoothness.
  React.useEffect(() => {
    if (growNonce === 0) return;
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      if (!drag.current) {
        const h = computeHeights();
        if (h) apply(h[snap], false, h.half);
      }
      if (t - start < 320) raf = requestAnimationFrame(tick);
      else measure(); // one final measure to sync `heights` state to the settled size
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [growNonce, snap, computeHeights, apply, measure]);

  // Clamped to [peek, full]. Returns the amount not absorbed, so the caller can spill it into a list.
  const dragSheet = React.useCallback(
    (delta: number) => {
      const cur = appliedH.current ?? sheetRef.current?.offsetHeight ?? 0;
      const next = Math.max(heights.peek, Math.min(heights.full, cur + delta));
      if (next !== cur) apply(next, false, heights.half);
      return delta - (next - cur);
    },
    [apply, heights],
  );

  // The handle sits over nothing scrollable, so it drags the sheet from the first pixel.
  const onHandleDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      scroller: null,
      hScroller: null,
      mode: "active",
      fromPeek: false, // the handle always drags the sheet; there is no list under it
    };
  };

  // A drag can start anywhere (like Google Maps): one vertical scroll chain over the inner list under the
  // finger and the sheet (see onMove). Captured only once past the threshold, so a tap stays a click on
  // its row; `[&_*]:touch-none` stops the browser claiming a native scroll before then. A mouse leaves
  // `scroller` null (lists scroll by wheel), so a press-drag just moves the sheet.
  const onBodyDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      scroller:
        e.pointerType === "touch"
          ? findScroller(e.target as HTMLElement, bodyRef.current)
          : null,
      hScroller:
        e.pointerType === "touch"
          ? findHScroller(e.target as HTMLElement, bodyRef.current)
          : null,
      mode: "undecided",
      fromPeek:
        (appliedH.current ?? sheetRef.current?.offsetHeight ?? heights.peek) <=
        heights.peek + 1,
    };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.mode === "undecided") {
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      // Still a tap: let it reach the row's click.
      if (Math.abs(dy) < DRAG_THRESHOLD && Math.abs(dx) < DRAG_THRESHOLD)
        return;
      if (Math.abs(dx) > Math.abs(dy)) {
        d.mode = d.hScroller ? "hscroll" : "dead";
        d.x = e.clientX; // rebaseline so the threshold slop doesn't jump the scroll
      } else {
        d.mode = "active";
        d.y = e.clientY; // rebaseline so the threshold slop doesn't jump the sheet
      }
      if (d.mode === "dead") return;
      // Now, not on press, so a plain tap keeps its click.
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (d.mode === "hscroll") {
      const dx = e.clientX - d.x;
      d.x = e.clientX;
      if (d.hScroller) d.hScroller.scrollLeft -= dx;
      e.preventDefault();
      return;
    }
    if (d.mode !== "active") return;
    // Incremental delta (+ down / − up), routed along the scroll chain.
    let dy = e.clientY - d.y;
    d.y = e.clientY;
    const sc = d.scroller;
    if (dy > 0) {
      // Pull down: scroll the list toward its top first, then collapse the sheet with the leftover.
      if (sc && sc.scrollTop > 0) {
        const consumed = Math.min(sc.scrollTop, dy);
        sc.scrollTop -= consumed;
        dy -= consumed;
      }
      if (dy > 0) dragSheet(-dy);
    } else if (dy < 0) {
      // Pull up: the list first, then the sheet, mirroring pull down. Except from peek, where the list is
      // clipped to the ~110px strip, so giving it the gesture would consume the drag invisibly.
      const room = sc ? sc.scrollHeight - sc.clientHeight - sc.scrollTop : 0;
      if (!d.fromPeek && sc && room > 0) {
        const consumed = Math.min(room, -dy);
        sc.scrollTop += consumed;
        dy += consumed; // dy is negative, so this shrinks it toward 0
      }
      if (dy < 0) {
        const leftover = dragSheet(-dy); // -dy>0 grows the sheet; leftover is the unabsorbed up-px
        if (leftover > 0 && sc) sc.scrollTop += leftover;
      }
    }
    e.preventDefault();
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.mode !== "active") return;
    const h =
      appliedH.current ?? sheetRef.current?.offsetHeight ?? heights.peek;
    let nearest: Snap = "peek";
    let best = Infinity;
    for (const s of ["full", "half", "peek"] as Snap[]) {
      const dist = Math.abs(heights[s] - h);
      if (dist < best) [best, nearest] = [dist, s];
    }
    apply(heights[nearest], true, heights.half);
    if (nearest !== snap) onSnapChange(nearest);
  };

  return (
    <>
      {/* Positioned imperatively by apply(), so it tracks the edge through a drag. No React-managed `bottom`:
      a background re-render mid-drag would snap it back. No left inset, so the map stays tappable beside the
      control; z-10 under the sheet's z-20. */}
      {aside && (
        <div
          className="pointer-events-none absolute right-(--panel-gap) z-10 flex max-w-[calc(100%-2*var(--panel-gap))] flex-col items-end gap-2"
          ref={asideRef}
        >
          {aside}
        </div>
      )}
      {/* Solid, unlike the glass PANEL_SURFACE elsewhere: a viewport-wide blur is costly on low-end devices
      and hurts contrast over a busy map.

      absolute, not fixed, so the sheet stays inside the app's min-w container below the min width. The
      container is h-dvh at top:0, so bottom-0 is the visible bottom edge on mobile. */}
      <div
        className="absolute inset-x-0 bottom-0 z-20 flex select-none flex-col overflow-hidden rounded-t-xl bg-ptv-black-10 text-text shadow-2xl"
        ref={sheetRef}
      >
        <div
          className="flex shrink-0 touch-none cursor-grab items-center justify-center pt-2 active:cursor-grabbing"
          onPointerCancel={onUp}
          onPointerDown={onHandleDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          ref={handleRef}
        >
          <div className="h-1.5 w-10 rounded-full bg-white/40" />
        </div>
        <div
          // We scroll the inner lists by hand, so the browser must never claim a native scroll (pointercancel
          // kills the drag). touch-action:none must be on the scrollers themselves: an ancestor's doesn't
          // reach past the nearest scroll container, hence `[&_*]:touch-none`.
          className={`flex flex-1 flex-col overflow-hidden ${"touch-none [&_*]:touch-none"}`}
          onPointerCancel={onUp}
          onPointerDown={onBodyDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          ref={bodyRef}
          // Never below the mid content height: under mid the layout stays and overflow-hidden clips it,
          // rather than compressing the lists.
          style={{ minHeight: Math.max(0, heights.half - heights.handle) }}
        >
          {children}
        </div>
      </div>
    </>
  );
}
