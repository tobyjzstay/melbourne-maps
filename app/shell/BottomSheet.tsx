import React from "react";
import {
  PANEL_GAP,
  setSheetHalfHeight,
  setSheetHeight,
} from "../hooks/useLayoutMode";

export type Snap = "peek" | "half" | "full";

// Never taller than this fraction of the viewport (leaves the map peeking above).
const MAX_FRACTION = 0.92;

// How far a press must travel before it's treated as a drag (below this it's a tap/click on a row).
const DRAG_THRESHOLD = 6;

// The settle animation, shared by the sheet's own height and by anything riding its top edge (see
// `aside`) — ONE duration and curve, so the two can't drift apart mid-animation.
const SETTLE = "260ms cubic-bezier(0.32, 0.72, 0, 1)";

// Nearest scrollable ancestor of `from`, stopping before `within` (the sheet body, which never scrolls
// itself). Used to arbitrate a drag-anywhere gesture against an inner list: while a list can still absorb
// the scroll, it wins; only once it's at its edge does the drag move the whole sheet.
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

// Nearest horizontally-scrollable ancestor (the overflowing tab bar). `touch-action:none` disables native
// panning across the sheet, so a horizontal drag over one of these is scrolled by hand — see onMove.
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

// The MOBILE drag-up sheet. Its snap heights are MEASURED from the content:
//     peek — everything up to its [data-snap="peek"] marker (the header)
//     half — peek + `halfExtra` px (the caller's "at least this much of the sections" allowance)
//     full — the whole content (capped at MAX_FRACTION of the viewport, after which the lists scroll)
// The content fills the container and its lists scroll internally.
//
// This used to double as the TABLET side panel under `variant="panel"`, with every drag and measurement
// path guarded by an `if (!sheet)`. Tablet now builds its panel from <Panel>, the same component the
// desktop cards use, so all of that is gone — see ResponsiveLayout.
export function BottomSheet({
  snap,
  onSnapChange,
  halfExtra = 180,
  aside,
  contentKey,
  growNonce = 0,
  children,
}: {
  /** Floating map chrome that RIDES THE SHEET'S TOP EDGE, bottom-right (the locate FAB). It is the
   *  sheet's business because only the sheet knows where its edge is at any instant — including
   *  mid-drag, so the control stays finger-locked to the edge rather than jumping between snaps.
   *
   *  It rides the edge only up to the MID snap, and the sheet is painted OVER it (z-20 vs z-10): growing
   *  mid→full slides the sheet across it instead of pushing it further up the screen, which is what
   *  Google Maps does and the reason it works — a control that kept climbing would end up in the status
   *  bar, and it would move under a thumb that is busy dragging. */
  aside?: React.ReactNode;
  children: React.ReactNode;
  // Identifies the current view (e.g. "filters" vs "details"). When it changes, the height difference
  // between the two views animates even at the same snap — see the settle effect.
  contentKey?: string;
  // Bumped when the header's size is CHANGING under its own animation (the Filters toggle row opening).
  // The ResizeObserver can't see it (the body box is pinned to the sheet height), so we re-track the
  // height frame-by-frame for a short window instead — see the effect below.
  growNonce?: number;
  halfExtra?: number;
  onSnapChange: (s: Snap) => void;
  snap: Snap;
}) {
  const sheetRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLDivElement>(null);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const asideRef = React.useRef<HTMLDivElement>(null);
  // The aside's own height, cached rather than read in apply(): that runs on every pointermove of a
  // drag, and an offsetHeight read between two style writes forces a synchronous layout each frame.
  const asideHeight = React.useRef(0);
  const drag = React.useRef<{
    // Was the sheet at its smallest snap when the finger went down? Decided once per gesture, not per
    // move: an upward drag from peek grows the sheet, and re-deciding as it grows would hand the rest of
    // the same drag to the list a few pixels in.
    fromPeek: boolean;
    hScroller: HTMLElement | null; // horizontally-scrollable el under the finger (the tab bar), touch only
    // active = vertical drag/scroll chain; hscroll = horizontal scroll of `hScroller`; dead = horizontal
    // with nothing to scroll sideways, ignore the rest of the gesture.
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

  // Read the three snap heights from the current DOM. Pure (no state) so the settle effect can grab a
  // FRESH target on a snap change, before the setHeights re-render lands.
  const computeHeights = React.useCallback(() => {
    const body = bodyRef.current;
    if (!body) return null;
    const handleH = handleRef.current?.offsetHeight ?? 44;
    const maxH = window.innerHeight * MAX_FRACTION;
    const top = body.getBoundingClientRect().top;
    // Header height = the summary marker's bottom relative to the content top. The header is a shrink-0
    // block present from the first render (it's the selection's own data), so this is stable. Rounded so
    // sub-pixel jitter (font reflow, a poll nudging text metrics) never nudges the snap.
    const peekEl = body.querySelector<HTMLElement>('[data-snap="peek"]');
    const headerH = Math.round(
      peekEl
        ? peekEl.getBoundingClientRect().bottom - top
        : Math.min(body.scrollHeight, 180),
    );
    const clamp = (h: number) => Math.round(Math.min(handleH + h, maxH));
    // Full is a fixed height (the viewport max) regardless of content, so "fully expanded" is consistent
    // across selections and tabs; longer content just scrolls within it. peek ≤ half ≤ full.
    const full = Math.round(maxH);
    // Half = the first list's top + a FIXED `halfExtra` (~5 rows, see ResponsiveLayout), so the mid snap
    // always shows a whole number of rows and never resizes on a tab switch. Both parts are now constant
    // across tabs: the [data-snap="sections"] marker's top sits below the Hatch banners, and the chrome
    // between it and the first [data-snap-list] is the tab bar, which is a fixed single line (SegmentTabs
    // used to wrap to two rows when the source badge didn't fit, which is why this used to track the
    // TALLEST chrome seen at a given width and reset it on resize — the badge is gone, so it doesn't).
    // Falls back to the header when there's no marker (the filters view).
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
    // Publish the live half height here (during the layout-effect pass, before paint) so a fit fired in
    // the same interaction — deferred one frame, see the selection handlers — reads the CURRENT content's
    // mid height, not the previous view's. getFitPadding (useLayoutMode) clears exactly this.
    setSheetHalfHeight(next.half);
    // Bail if nothing moved — measure re-runs on background re-renders (vehicle polls) that don't change
    // the header, and those must not trigger a re-render.
    setHeights((prev) =>
      prev.peek === next.peek &&
      prev.half === next.half &&
      prev.full === next.full &&
      prev.handle === next.handle
        ? prev
        : next,
    );
  }, [computeHeights]);

  // When the mid snap has clamped to the max, "half" and "full" are the same sheet — so say `full`.
  //
  // `half` is capped at `full` (see computeHeights), and a tall header can push it there: on a 440px
  // phone with a vehicle selected — image, attribute chips, a disruption banner — the mid base plus its
  // five-row allowance came to 406px against a 405px maximum. The sheet was then visually fully expanded
  // while the state still said "half", so dragging up did nothing, and every focus re-raised it to a snap
  // it was already at.
  React.useEffect(() => {
    if (snap === "half" && heights.half >= heights.full) onSnapChange("full");
  }, [snap, heights.half, heights.full, onSnapChange]);

  // Re-measure when the content changes (selection, tab switch) or the header reflows (font load).
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    measure();
    // The body's own ResizeObserver catches width changes (a resize) as well as height; computeHeights
    // drops the accumulated max chrome whenever the width changes, so the mid re-measures then — while a
    // tab switch (same width) keeps the max, so the panel stays at the Stops-page height across tabs.
    const ro = new ResizeObserver(() => measure());
    ro.observe(body);
    return () => ro.disconnect();
  }, [measure, children]);

  // The half height is published from measure() (above). Clear it when this sheet goes away: off mobile
  // there is no sheet, and a stale value would keep reserving room at the bottom of every map fit.
  React.useEffect(() => {
    return () => {
      setSheetHalfHeight(null);
      setSheetHeight(null);
    };
  }, []);

  // Block text selection inside the sheet body. The header is `select-text`, and on
  // touch a press-drag over selectable text starts a native selection that fires pointercancel and kills the
  // drag (verified). Preventing `selectstart` stops that at the source without touching pointerdown's default,
  // so tap→click on rows/checkboxes still fires.
  React.useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const block = (e: Event) => e.preventDefault();
    body.addEventListener("selectstart", block);
    return () => body.removeEventListener("selectstart", block);
  }, []);

  // Track the aside's height, which apply() needs to tell whether the sheet has covered it. Observed
  // rather than assumed so a second control in the slot doesn't silently break the test. Declared ABOVE
  // the settle effect so the first measurement lands before the first apply() reads it.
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
  // `half` is passed in rather than read from state so that a settle aiming at a FRESH measurement
  // positions the aside against that same measurement — see the settle effect.
  const apply = React.useCallback(
    (h: number, withAnim: boolean, half: number) => {
      const el = sheetRef.current;
      if (!el) return;
      el.style.transition = withAnim ? `height ${SETTLE}` : "none";
      el.style.height = `${h}px`;
      const aside = asideRef.current;
      if (aside) {
        // One gap above the sheet's top edge, and never above the MID snap's — so mid→full leaves it
        // exactly where it was and the sheet grows across it. Same curve as the height, so the two move
        // as one piece.
        aside.style.transition = withAnim ? `bottom ${SETTLE}` : "none";
        aside.style.bottom = `${Math.min(h, half) + PANEL_GAP}px`;
        // Fully behind the sheet → out of the tab order and off the a11y tree. The sheet already eats
        // the taps (higher z-index, opaque), but a control nobody can see must not be focusable either.
        // Not simply `snap === "full"`: where the mid snap has clamped to the max the two heights are
        // equal, and the control is then still sitting visibly above a fully-open sheet.
        aside.inert = h > Math.min(h, half) + PANEL_GAP + asideHeight.current;
      }
      appliedH.current = h;
    },
    [],
  );

  // Settle to the current snap's measured height. Animate when the snap itself changes (drag, selection)
  // OR when the view switches (contentKey change — e.g. filters ⇄ details), so navigating between the two
  // panels glides between their heights. A plain re-measure at the same snap in the SAME view (content
  // load, tab switch, a poll nudging metrics) still applies instantly, so the sheet never plays a slow
  // collapse/grow for those. Never while dragging.
  const prevSnap = React.useRef(snap);
  const prevContentKey = React.useRef(contentKey);
  React.useLayoutEffect(() => {
    if (!drag.current) {
      const snapChanged = prevSnap.current !== snap;
      const viewChanged = prevContentKey.current !== contentKey;
      // On a snap change, aim the animation at a FRESH measurement. Selecting also swaps the content, so
      // `heights` re-measures a render later; without this the animation would target the stale height and
      // then jump instantly to the real one (the "mid state renders instantly" glitch).
      const fresh = snapChanged ? computeHeights() : null;
      const target = fresh ? fresh[snap] : heights[snap];
      // Publish the current SETTLED snap height (not mid-drag — the settle never runs while dragging) so
      // fits/follows can reserve the map actually visible above the sheet at this snap. See setSheetHeight.
      setSheetHeight(target);
      // Skip if the height already matches what we last applied. Crucial when a snap change coincides with
      // a content swap (peek→half on select): the swap's setHeights triggers a second render whose settle
      // would otherwise re-apply the SAME height with transition:none — instantly killing the animation
      // this pass just started. Only a genuine height change (tab switch content load) re-applies.
      if (target !== appliedH.current) {
        apply(
          target,
          animate.current && (snapChanged || viewChanged),
          fresh ? fresh.half : heights.half,
        );
        // Consume the view switch only once its resize has actually been applied. A view swap lands its
        // fresh height a render after contentKey flips (measure → setHeights → re-render); consuming here
        // (not unconditionally) keeps `viewChanged` true across that gap so the resize animates.
        prevContentKey.current = contentKey;
      }
    }
    prevSnap.current = snap;
    animate.current = true;
  }, [snap, heights, apply, computeHeights, contentKey]);

  // The header is mid-animation (Filters toggle row opening/closing). The ResizeObserver won't catch it —
  // the body box is pinned to the sheet height, so the growing content just overflows. Instead, re-track
  // the sheet to the header's CURRENT height every frame for a short window, so it grows/shrinks in sync
  // with that animation and content below it (the search) stays visually anchored. Instant per-frame
  // applies — the header's own transition supplies the smoothness. Never while dragging.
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

  // Move the sheet by `delta` px (+ grows, − shrinks), clamped to [peek, full]. Returns the amount NOT
  // absorbed (i.e. the sheet was already at that clamp), so the caller can spill the leftover into a list.
  const dragSheet = React.useCallback(
    (delta: number) => {
      const cur = appliedH.current ?? sheetRef.current?.offsetHeight ?? 0;
      const next = Math.max(heights.peek, Math.min(heights.full, cur + delta));
      if (next !== cur) apply(next, false, heights.half);
      return delta - (next - cur);
    },
    [apply, heights],
  );

  // Handle: an unconditional sheet drag from the first pixel — it sits above the content, over nothing scrollable.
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

  // Body: a drag can start anywhere (like Google Maps). The gesture is a single vertical "scroll chain" over
  // the inner list (if the finger is on one) and the sheet — see onMove. We DON'T capture on press: a pure tap
  // must stay a tap (capturing to the body would redirect the click off the row and eat it). We only capture
  // once movement crosses the threshold and we commit to a drag. `[&_*]:touch-none` (below) is what stops the
  // browser claiming a native scroll before then — without it the inner list would scroll and pointercancel
  // the gesture. Mouse leaves `scroller` null (lists scroll via the wheel), so a press-drag just moves the sheet.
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
      // Below the threshold it's still a tap — let it fall through to the row's click (no preventDefault yet).
      if (Math.abs(dy) < DRAG_THRESHOLD && Math.abs(dx) < DRAG_THRESHOLD)
        return;
      // Horizontal intent: scroll the tab bar under the finger if there is one; otherwise sit it out.
      if (Math.abs(dx) > Math.abs(dy)) {
        d.mode = d.hScroller ? "hscroll" : "dead";
        d.x = e.clientX; // rebaseline so the threshold slop doesn't jump the scroll
      } else {
        d.mode = "active";
        d.y = e.clientY; // rebaseline so the threshold slop doesn't jump the sheet
      }
      if (d.mode === "dead") return;
      // Capture now (not on press): keeps the events coming for the rest of the drag without stealing the
      // click from a plain tap that never crossed the threshold.
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (d.mode === "hscroll") {
      // Native panning is off (touch-action:none), so move the tab bar by hand, finger-locked.
      const dx = e.clientX - d.x;
      d.x = e.clientX;
      if (d.hScroller) d.hScroller.scrollLeft -= dx;
      e.preventDefault();
      return;
    }
    if (d.mode !== "active") return;
    // Incremental finger delta since the last move (+ down / − up), routed along the scroll chain.
    let dy = e.clientY - d.y;
    d.y = e.clientY;
    const sc = d.scroller;
    if (dy > 0) {
      // Pull DOWN: scroll the list toward its top first, then collapse the sheet with the leftover.
      if (sc && sc.scrollTop > 0) {
        const consumed = Math.min(sc.scrollTop, dy);
        sc.scrollTop -= consumed;
        dy -= consumed;
      }
      if (dy > 0) dragSheet(-dy);
    } else if (dy < 0) {
      // Pull UP: the mirror of the above — the list first, the sheet with what is left over.
      //
      // It used to grow the sheet first, which made the two directions disagree: at the mid snap you
      // could swipe down and the list scrolled (correct), but swiping up to read further down that same
      // list snapped the sheet to full instead. One rule now — the inner scroller gets the gesture until
      // it runs out, in both directions.
      //
      // Except from PEEK, where an upward drag has to open the sheet. The list is real and scrollable
      // there too, just clipped to the ~110px strip on show, so giving it the gesture would consume the
      // whole drag invisibly and leave the sheet openable only by its handle.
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
      {/* Map chrome riding the sheet's top edge — positioned imperatively by apply(), so it tracks the
        edge through a drag as well as a settle. `bottom` is left unset here on purpose: the first
        apply() runs in a layout effect, before paint, and a React-managed style would fight it (a
        background re-render mid-drag would snap it back to the last rendered snap).

        No left inset, so the box is only as wide as the control and the rest of the map stays tappable
        through it. z-10 against the sheet's z-20 is what lets the sheet grow over it. */}
      {aside && (
        <div
          className="pointer-events-none absolute right-(--panel-gap) z-10 flex max-w-[calc(100%-2*var(--panel-gap))] flex-col items-end gap-2"
          ref={asideRef}
        >
          {aside}
        </div>
      )}
      {/* overflow-hidden clips the body to the container box.

        A SOLID surface, deliberately unlike the glass PANEL_SURFACE every other panel wears: a
        viewport-wide blurred sheet is costly on low-end devices and hurts contrast over a busy map.

        absolute (not fixed) so the sheet lives inside the app's min-w container and scrolls with it when
        the viewport is below the min width, instead of pinning to a narrower viewport. The container is
        h-dvh at top:0, so bottom-0 is the same visual position as fixed otherwise — and being dvh rather
        than vh, that position is the visible bottom edge on mobile, not one address-bar's height below it. */}
      <div
        className="absolute inset-x-0 bottom-0 z-20 flex select-none flex-col overflow-hidden rounded-t-xl bg-ptv-black-10 text-text shadow-2xl"
        ref={sheetRef}
      >
        {/* Drag handle. */}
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
          // Drag-anywhere (sheet only): the body drives a single vertical scroll chain (inner list → sheet)
          // from a press anywhere — see onMove/onBodyDown. We scroll the inner lists manually, so the browser
          // must never claim a native scroll (that fires pointercancel and kills the drag). touch-action:none is
          // needed on the SCROLLERS themselves, not just the body: the intersection that decides a touch's
          // allowed actions stops at the nearest scroll container, so an ancestor's touch-none doesn't reach an
          // inner overflow list. `[&_*]:touch-none` applies it to every descendant.
          // keeps default touch-action so its lists scroll natively.
          className={`flex flex-1 flex-col overflow-hidden ${"touch-none [&_*]:touch-none"}`}
          onPointerCancel={onUp}
          onPointerDown={onBodyDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          ref={bodyRef}
          // Sheet: the body never shrinks below the MID content height (header + section chrome + 5 rows) —
          // below mid the sheet keeps this layout and overflow-hidden clips it off the bottom of the screen
          // rather than compressing the lists; above mid it grows (flex-1).
          style={{ minHeight: Math.max(0, heights.half - heights.handle) }}
        >
          {children}
        </div>
      </div>
    </>
  );
}
