import React from "react";

export type Snap = "peek" | "half" | "full";

// Never taller than this fraction of the viewport (leaves the map peeking above).
const MAX_FRACTION = 0.92;

// A bottom sheet whose snap heights are MEASURED from the content, not fixed viewport fractions:
//   peek — the content's summary: everything up to its [data-snap="peek"] marker (the header)
//   half — peek + `halfExtra` px (the caller's "at least this much of the sections" allowance)
//   full — the whole content (header + the natural height of its [data-snap="list"] regions),
//          capped at MAX_FRACTION of the viewport, after which the inner lists scroll
// The content itself uses the normal fit layout (it fills the sheet; its lists scroll internally) — the
// sheet just picks a height that always leaves the sections real room. Handle-only drag so it never
// fights the inner scroll; the map stays visible behind it.
export function BottomSheet({
  snap,
  onSnapChange,
  halfExtra = 180,
  children,
}: {
  snap: Snap;
  onSnapChange: (s: Snap) => void;
  halfExtra?: number;
  children: React.ReactNode;
}) {
  const sheetRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLDivElement>(null);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{ y: number; h: number } | null>(null);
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
    // Half = header + a FIXED `halfExtra` (the section's chrome + ~5 rows of list, see ResponsivePanels).
    // Pre-computed from the header alone — it never measures the async list, so the sheet doesn't resize
    // when the list mounts. halfExtra is sized to a whole number of rows, so rows aren't clipped.
    const half = Math.min(clamp(headerH + halfExtra), full);
    const peek = Math.min(clamp(headerH), half);
    return { peek, half, full, handle: handleH };
  }, [halfExtra]);

  const measure = React.useCallback(() => {
    const next = computeHeights();
    if (!next) return;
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
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(body);
    return () => ro.disconnect();
  }, [measure, children]);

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

  // Settle to the current snap's measured height. Animate ONLY when the snap itself changes (drag,
  // selection); a re-measure at the same snap (content load, tab switch) applies instantly so the sheet
  // never plays a slow collapse/grow. Never while dragging.
  const prevSnap = React.useRef(snap);
  React.useLayoutEffect(() => {
    if (!drag.current) {
      const snapChanged = prevSnap.current !== snap;
      // On a snap change, aim the animation at a FRESH measurement. Selecting also swaps the content, so
      // `heights` re-measures a render later; without this the animation would target the stale height and
      // then jump instantly to the real one (the "mid state renders instantly" glitch).
      const fresh = snapChanged ? computeHeights() : null;
      const target = fresh ? fresh[snap] : heights[snap];
      // Skip if the height already matches what we last applied. Crucial when a snap change coincides with
      // a content swap (peek→half on select): the swap's setHeights triggers a second render whose settle
      // would otherwise re-apply the SAME height with transition:none — instantly killing the animation
      // this pass just started. Only a genuine height change (tab switch content load) re-applies.
      if (target !== appliedH.current) {
        apply(target, animate.current && snapChanged);
      }
    }
    prevSnap.current = snap;
    animate.current = true;
  }, [snap, heights, apply, computeHeights]);

  const onDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, h: sheetRef.current?.offsetHeight ?? 0 };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const h = drag.current.h - (e.clientY - drag.current.y);
    apply(Math.max(heights.peek, Math.min(heights.full, h)), false);
  };
  const onUp = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const h = drag.current.h - (e.clientY - drag.current.y);
    drag.current = null;
    let nearest: Snap = "peek";
    let best = Infinity;
    for (const s of ["full", "half", "peek"] as Snap[]) {
      const d = Math.abs(heights[s] - h);
      if (d < best) [best, nearest] = [d, s];
    }
    apply(heights[nearest], true);
    if (nearest !== snap) onSnapChange(nearest);
  };

  return (
    <div
      ref={sheetRef}
      // overflow-hidden so the body (frozen at the mid height, see below) is clipped to the sheet's box
      // when shorter — the extra content is clipped off the bottom of the screen rather than compressed.
      className="fixed inset-x-0 bottom-0 z-20 flex flex-col overflow-hidden rounded-t-xl bg-ptv-black-10/80 text-text shadow-2xl ring-1 ring-white/20 backdrop-blur"
    >
      <div
        ref={handleRef}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        className="flex shrink-0 touch-none cursor-grab items-center justify-center py-3 active:cursor-grabbing"
      >
        <div className="h-1.5 w-10 rounded-full bg-white/40" />
      </div>
      <div
        ref={bodyRef}
        // The body never shrinks below the MID content height (header + section chrome + 5 rows): below
        // mid the sheet keeps this layout and the sheet's overflow-hidden clips it off the bottom of the
        // screen, instead of compressing the lists. Above mid it grows to fill (flex-1) so lists expand.
        style={{ minHeight: Math.max(0, heights.half - heights.handle) }}
        className="flex flex-1 flex-col overflow-hidden"
      >
        {children}
      </div>
    </div>
  );
}
