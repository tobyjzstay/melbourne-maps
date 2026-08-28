import React from "react";
import { setSheetHalfHeight, setSheetHeight } from "./useLayoutMode";

export type Snap = "peek" | "half" | "full";

// Never taller than this fraction of the viewport (leaves the map peeking above).
const MAX_FRACTION = 0.92;

// How far a press must travel before it's treated as a drag (below this it's a tap/click on a row).
const DRAG_THRESHOLD = 6;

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

// The merged-layout container for tablet + mobile — ONE component so the content instance is reused
// (not remounted) when resizing across the two: only `variant` and the child props change.
//   variant="panel" (tablet) — a static full-height side panel; the snap machinery is inert.
//   variant="sheet" (mobile) — a drag-up bottom sheet whose snap heights are MEASURED from the content:
//     peek — everything up to its [data-snap="peek"] marker (the header)
//     half — peek + `halfExtra` px (the caller's "at least this much of the sections" allowance)
//     full — the whole content (capped at MAX_FRACTION of the viewport, after which the lists scroll)
// In both, the content fills the container and its lists scroll internally. The drag handle and height
// management exist only in sheet mode; the body sits at a stable position in both so it survives the swap.
export function BottomSheet({
  variant = "sheet",
  snap,
  onSnapChange,
  halfExtra = 180,
  contentKey,
  growNonce = 0,
  children,
}: {
  variant?: "sheet" | "panel";
  snap: Snap;
  onSnapChange: (s: Snap) => void;
  halfExtra?: number;
  // Identifies the current view (e.g. "filters" vs "details"). When it changes, the height difference
  // between the two views animates even at the same snap — see the settle effect.
  contentKey?: string;
  // Bumped when the header's size is CHANGING under its own animation (the Filters toggle row opening).
  // The ResizeObserver can't see it (the body box is pinned to the sheet height), so we re-track the
  // height frame-by-frame for a short window instead — see the effect below.
  growNonce?: number;
  children: React.ReactNode;
}) {
  const sheet = variant === "sheet";
  const sheetRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLDivElement>(null);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{
    startX: number;
    startY: number;
    x: number; // last clientX — for scrolling a horizontal scroller (the tab bar) incrementally
    y: number; // last clientY — deltas are consumed incrementally so scroll↔drag can hand off mid-gesture
    scroller: HTMLElement | null; // inner list under the finger (touch only); null → drag the sheet directly
    hScroller: HTMLElement | null; // horizontally-scrollable el under the finger (the tab bar), touch only
    // active = vertical drag/scroll chain; hscroll = horizontal scroll of `hScroller`; dead = horizontal
    // with nothing to scroll sideways, ignore the rest of the gesture.
    mode: "undecided" | "active" | "hscroll" | "dead";
  } | null>(null);
  const animate = React.useRef(false);
  // Tallest "sections top → first list top" (the tab bar + gaps) seen at the current width. The Stops tab
  // is the tallest — its source badge can wrap the tab bar to two rows — so pinning the mid snap to this
  // max keeps the panel at the Stops-page height across every tab. Reset when the width changes (only a
  // resize can change where the tab bar wraps), so it also shrinks back when a wider sheet un-wraps it.
  const chromeRef = React.useRef(0);
  const widthRef = React.useRef(0);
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
    // Half = the sections' top + the TALLEST chrome (tab bar) seen + a FIXED `halfExtra` (~5 rows, see
    // ResponsivePanels). The [data-snap="sections"] marker's top is constant across tabs (below the Hatch
    // banners); the chrome (marker top → first [data-snap-list] top) is the tab bar, which is TALLEST on
    // the Stops tab (its source badge can wrap it to two rows). Pinning to that max fixes the mid to the
    // Stops-page height, so switching to a shorter-tab-bar tab — or one with no list at all — never
    // resizes the sheet. It also keeps a full 5 rows there (`halfExtra` is a pure row allowance, never
    // eaten by the tab bar). Falls back to the header when there's no marker (the filters view).
    // A width change is the only thing that can re-wrap the tab bar, so drop the accumulated max there —
    // this lets the mid SHRINK back when a wider sheet un-wraps the Stops tab bar, and re-measure on any
    // tab. Same width (a tab switch, a poll) keeps the max, so switching tabs never resizes the panel.
    const width = body.clientWidth;
    if (width !== widthRef.current) {
      widthRef.current = width;
      chromeRef.current = 0;
    }
    const sectionsEl = body.querySelector<HTMLElement>('[data-snap="sections"]');
    let midBase = headerH;
    if (sectionsEl) {
      const sectionsTop = Math.round(sectionsEl.getBoundingClientRect().top - top);
      const listEl = sectionsEl.querySelector<HTMLElement>("[data-snap-list]");
      if (listEl) {
        const chrome =
          Math.round(listEl.getBoundingClientRect().top - top) - sectionsTop;
        if (chrome > chromeRef.current) chromeRef.current = chrome;
      }
      midBase = sectionsTop + chromeRef.current;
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

  // Re-measure when the content changes (selection, tab switch) or the header reflows (font load).
  // Sheet variant only — the panel variant is CSS-sized, so there are no snap heights to measure.
  React.useLayoutEffect(() => {
    if (!sheet) return;
    const body = bodyRef.current;
    if (!body) return;
    measure();
    // The body's own ResizeObserver catches width changes (a resize) as well as height; computeHeights
    // drops the accumulated max chrome whenever the width changes, so the mid re-measures then — while a
    // tab switch (same width) keeps the max, so the panel stays at the Stops-page height across tabs.
    const ro = new ResizeObserver(() => measure());
    ro.observe(body);
    return () => ro.disconnect();
  }, [measure, children, sheet]);

  // The half height is published from measure() (above). Clear it when this sheet goes away — the tablet
  // panel variant is CSS-sized and doesn't drive the mobile bottom padding, and on unmount (→ desktop)
  // there's no sheet to clear for.
  React.useEffect(() => {
    if (!sheet) {
      setSheetHalfHeight(null);
      setSheetHeight(null);
    }
    return () => {
      setSheetHalfHeight(null);
      setSheetHeight(null);
    };
  }, [sheet]);

  // Block text selection inside the sheet body (sheet variant only). The header is `select-text`, and on
  // touch a press-drag over selectable text starts a native selection that fires pointercancel and kills the
  // drag (verified). Preventing `selectstart` stops that at the source without touching pointerdown's default,
  // so tap→click on rows/checkboxes still fires. The tablet panel keeps selection (it isn't draggable).
  React.useEffect(() => {
    const body = bodyRef.current;
    if (!sheet || !body) return;
    const block = (e: Event) => e.preventDefault();
    body.addEventListener("selectstart", block);
    return () => body.removeEventListener("selectstart", block);
  }, [sheet]);

  const appliedH = React.useRef<number | null>(null);
  const apply = React.useCallback((h: number, withAnim: boolean) => {
    const el = sheetRef.current;
    if (!el) return;
    el.style.transition = withAnim
      ? "height 260ms cubic-bezier(0.32, 0.72, 0, 1)"
      : "none";
    el.style.height = `${h}px`;
    appliedH.current = h;
  }, []);

  // Settle to the current snap's measured height. Animate when the snap itself changes (drag, selection)
  // OR when the view switches (contentKey change — e.g. filters ⇄ details), so navigating between the two
  // panels glides between their heights. A plain re-measure at the same snap in the SAME view (content
  // load, tab switch, a poll nudging metrics) still applies instantly, so the sheet never plays a slow
  // collapse/grow for those. Never while dragging.
  const prevSnap = React.useRef(snap);
  const prevContentKey = React.useRef(contentKey);
  React.useLayoutEffect(() => {
    const el = sheetRef.current;
    if (!sheet) {
      // Panel variant (tablet): CSS sizes it (top-3/bottom-3). Clear any inline height left from sheet
      // mode so a mobile→tablet resize doesn't keep a stale fixed height on the shared element.
      if (el) {
        el.style.height = "";
        el.style.transition = "";
      }
      appliedH.current = null;
      prevSnap.current = snap;
      prevContentKey.current = contentKey;
      animate.current = true;
      return;
    }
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
        apply(target, animate.current && (snapChanged || viewChanged));
        // Consume the view switch only once its resize has actually been applied. A view swap lands its
        // fresh height a render after contentKey flips (measure → setHeights → re-render); consuming here
        // (not unconditionally) keeps `viewChanged` true across that gap so the resize animates.
        prevContentKey.current = contentKey;
      }
    }
    prevSnap.current = snap;
    animate.current = true;
  }, [snap, heights, apply, computeHeights, sheet, contentKey]);

  // The header is mid-animation (Filters toggle row opening/closing). The ResizeObserver won't catch it —
  // the body box is pinned to the sheet height, so the growing content just overflows. Instead, re-track
  // the sheet to the header's CURRENT height every frame for a short window, so it grows/shrinks in sync
  // with that animation and content below it (the search) stays visually anchored. Instant per-frame
  // applies — the header's own transition supplies the smoothness. Never while dragging.
  React.useEffect(() => {
    if (!sheet || growNonce === 0) return;
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      if (!drag.current) {
        const h = computeHeights();
        if (h) apply(h[snap], false);
      }
      if (t - start < 320) raf = requestAnimationFrame(tick);
      else measure(); // one final measure to sync `heights` state to the settled size
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [growNonce, sheet, snap, computeHeights, apply, measure]);

  // Move the sheet by `delta` px (+ grows, − shrinks), clamped to [peek, full]. Returns the amount NOT
  // absorbed (i.e. the sheet was already at that clamp), so the caller can spill the leftover into a list.
  const dragSheet = React.useCallback(
    (delta: number) => {
      const cur = appliedH.current ?? sheetRef.current?.offsetHeight ?? 0;
      const next = Math.max(heights.peek, Math.min(heights.full, cur + delta));
      if (next !== cur) apply(next, false);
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
    };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.mode === "undecided") {
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      // Below the threshold it's still a tap — let it fall through to the row's click (no preventDefault yet).
      if (Math.abs(dy) < DRAG_THRESHOLD && Math.abs(dx) < DRAG_THRESHOLD) return;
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
      // Pull UP: expand the sheet toward full first, then scroll the list toward its bottom.
      const leftover = dragSheet(-dy); // -dy>0 grows the sheet; return is the unabsorbed up-px once full
      if (leftover > 0 && sc) sc.scrollTop += leftover;
    }
    e.preventDefault();
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.mode !== "active") return;
    const h = appliedH.current ?? sheetRef.current?.offsetHeight ?? heights.peek;
    let nearest: Snap = "peek";
    let best = Infinity;
    for (const s of ["full", "half", "peek"] as Snap[]) {
      const dist = Math.abs(heights[s] - h);
      if (dist < best) [best, nearest] = [dist, s];
    }
    apply(heights[nearest], true);
    if (nearest !== snap) onSnapChange(nearest);
  };

  return (
    // overflow-hidden clips the body to the container box. Positioning differs by variant; the rest is
    // shared. z-10/z-20 and absolute/fixed match the old tablet Panel / mobile sheet respectively.
    // Mobile (sheet) is a SOLID surface — no backdrop-blur (a large blurred sheet is costly on low-end
    // devices and hurts contrast over the busy map). The tablet panel keeps the glass look, like desktop.
    <div
      ref={sheetRef}
      className={`${
        sheet
          ? // absolute (not fixed) so the sheet lives inside the app's min-w container and scrolls with it
            // when the viewport is below the min width, instead of pinning to a narrower viewport. The
            // container is h-screen at top:0, so bottom-0 is the same visual position as fixed otherwise.
            "absolute inset-x-0 bottom-0 z-20 rounded-t-xl bg-ptv-black-10"
          : "absolute bottom-3 left-3 top-3 z-10 w-80 rounded-xl bg-ptv-black-10/80 backdrop-blur"
      } flex select-none flex-col overflow-hidden text-text shadow-2xl ring-1 ring-white/20`}
    >
      {/* Drag handle: sheet only. Rendered as a falsy at index 0 in panel mode so the body stays at a
          stable position and survives the variant swap. */}
      {sheet && (
        <div
          ref={handleRef}
          onPointerDown={onHandleDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          className="flex shrink-0 touch-none cursor-grab items-center justify-center pt-2 active:cursor-grabbing"
        >
          <div className="h-1.5 w-10 rounded-full bg-white/40" />
        </div>
      )}
      <div
        ref={bodyRef}
        // Sheet: the body never shrinks below the MID content height (header + section chrome + 5 rows) —
        // below mid the sheet keeps this layout and overflow-hidden clips it off the bottom of the screen
        // rather than compressing the lists; above mid it grows (flex-1). Panel: CSS-sized, plain flex-1.
        style={
          sheet
            ? { minHeight: Math.max(0, heights.half - heights.handle) }
            : undefined
        }
        // Drag-anywhere (sheet only): the body drives a single vertical scroll chain (inner list → sheet)
        // from a press anywhere — see onMove/onBodyDown. We scroll the inner lists manually, so the browser
        // must never claim a native scroll (that fires pointercancel and kills the drag). touch-action:none is
        // needed on the SCROLLERS themselves, not just the body: the intersection that decides a touch's
        // allowed actions stops at the nearest scroll container, so an ancestor's touch-none doesn't reach an
        // inner overflow list. `[&_*]:touch-none` applies it to every descendant. The panel variant (tablet)
        // keeps default touch-action so its lists scroll natively.
        onPointerDown={sheet ? onBodyDown : undefined}
        onPointerMove={sheet ? onMove : undefined}
        onPointerUp={sheet ? onUp : undefined}
        onPointerCancel={sheet ? onUp : undefined}
        className={`flex flex-1 flex-col overflow-hidden ${
          sheet ? "touch-none [&_*]:touch-none" : ""
        }`}
      >
        {children}
      </div>
    </div>
  );
}
