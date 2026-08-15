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
  });

  const measure = React.useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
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
    // Bail if nothing moved — measure re-runs on background re-renders (vehicle polls) that don't change
    // the header, and those must not trigger a re-render.
    setHeights((prev) =>
      prev.peek === peek && prev.half === half && prev.full === full
        ? prev
        : { peek, half, full },
    );
  }, [halfExtra]);

  // Re-measure when the content changes (selection, tab switch) or the header reflows (font load).
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(body);
    return () => ro.disconnect();
  }, [measure, children]);

  const apply = React.useCallback((h: number, withAnim: boolean) => {
    const el = sheetRef.current;
    if (!el) return;
    el.style.transition = withAnim
      ? "height 260ms cubic-bezier(0.32, 0.72, 0, 1)"
      : "none";
    el.style.height = `${h}px`;
  }, []);

  // Settle to the current snap's measured height. Animate ONLY when the snap itself changes (drag,
  // selection); a re-measure at the same snap (content load, tab switch) applies instantly so the sheet
  // never plays a slow collapse/grow. Never while dragging.
  const prevSnap = React.useRef(snap);
  React.useLayoutEffect(() => {
    if (!drag.current) {
      const snapChanged = prevSnap.current !== snap;
      apply(heights[snap], animate.current && snapChanged);
    }
    prevSnap.current = snap;
    animate.current = true;
  }, [snap, heights, apply]);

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
      className="fixed inset-x-0 bottom-0 z-20 flex flex-col rounded-t-xl bg-ptv-black-10/80 text-text shadow-2xl ring-1 ring-white/20 backdrop-blur"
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
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {children}
      </div>
    </div>
  );
}
