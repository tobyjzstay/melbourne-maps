import React from "react";

// Minimum list height (px) each pane keeps when the divider shrinks it: h-36 of rows (the heading sits
// on top for free and isn't counted). A pane's list may go below this only when it has fewer rows than
// that — so shrinking never leaves a list scrolling below h-36, nor adds a scrollbar to one that fits.
const PANE_FLOOR = 120;

// Natural (box-independent) sizes of a section: `chrome` (the heading + gaps, i.e. the section minus
// its list box) and `rows` (the summed list-row heights). Null while the list isn't mounted (e.g. a
// loading spinner). Rows are summed rather than read from scrollHeight, which clamps up to the
// flex-filled box when the list doesn't overflow.
function sectionParts(
  section: HTMLElement,
): { chrome: number; rows: number } | null {
  const ol = section.querySelector("ol");
  if (!ol) return null;
  const chrome = section.offsetHeight - ol.offsetHeight;
  const ocs = getComputedStyle(ol);
  let rows = parseFloat(ocs.paddingTop) + parseFloat(ocs.paddingBottom);
  for (const child of Array.from(ol.children)) {
    rows += (child as HTMLElement).offsetHeight;
  }
  return { chrome, rows };
}

type Result = {
  // Spread onto the secondary section element (a shrink-0 flex-col whose list is flex-1/overflow-y-auto).
  secondaryStyle: React.CSSProperties;
  // Spread onto the divider handle rendered between the two sections.
  dividerProps: { onPointerDown: (e: React.PointerEvent) => void };
  // True once the user has dragged the divider — the caller uses this to stop auto-recentering.
  isManual: boolean;
};

// Layout controller for a PRIMARY (top) + SECONDARY (bottom) split inside the info panel, with a
// draggable divider between them. Two modes:
//
//   - Auto (default): the secondary's list is capped at h-36 (the heading sits on top, uncounted) but
//     the cap lifts to fill any space the primary's natural content doesn't need — `maxHeight =
//     max(secondaryHeading + h-36, available − primaryContent − overhead)` — while still sizing to its
//     own content. A short primary frees room for a taller secondary; a tall primary keeps it at h-36.
//   - Manual: once the divider is dragged, the secondary gets a fixed `height` and the flex-1 primary
//     takes the rest. The chosen split is ephemeral React state — it is never persisted, and it resets
//     to Auto whenever `resetKey` changes (a new selection).
//
// Stability (no per-frame feedback loop) comes from measuring `available` against the PANEL's fixed max
// bottom (its offsetParent — an absolute, max-height container), not the body's live height, and from
// summing the primary's rows for its natural content rather than reading scrollHeight (which clamps to
// the flex-filled box). `revalidate` should change whenever either list's row count — or the primary's
// mounted/loading state — changes, since a ResizeObserver only sees box size, not scroll content.
export function useResizableSecondary(
  bodyRef: React.RefObject<HTMLElement | null>,
  primaryRef: React.RefObject<HTMLElement | null>,
  secondaryRef: React.RefObject<HTMLElement | null>,
  revalidate: unknown,
  resetKey: unknown,
): Result {
  const [autoMax, setAutoMax] = React.useState(PANE_FLOOR);
  // The manual split is intentionally not stored anywhere: it's tagged with the selection it was made
  // for, so it reads back as null (Auto) the moment the selection changes — no reset effect needed.
  const [split, setSplit] = React.useState<{ key: unknown; h: number }>();
  const manual = split && split.key === resetKey ? split.h : null;
  // Latest geometry, read by the (non-reactive) drag handler to clamp the drag.
  const geom = React.useRef({ available: 0, overhead: 0 });

  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    const primary = primaryRef.current;
    if (!body || !primary) return;

    const compute = () => {
      // Constraining ancestor = nearest positioned box = the absolute, max-height Panel. It is anchored
      // to the viewport top and grows downward, so its top is fixed; its content bottom is the deepest a
      // section can reach — a stable reference that doesn't move as the secondary (and panel) grow.
      const panel = body.offsetParent as HTMLElement | null;
      if (!panel) return;
      const pcs = getComputedStyle(panel);
      const panelMax = parseFloat(pcs.maxHeight);
      if (!Number.isFinite(panelMax)) return;
      const sectionsBottom =
        panel.getBoundingClientRect().top +
        panelMax -
        parseFloat(pcs.paddingBottom) -
        parseFloat(pcs.borderBottomWidth);

      const bcs = getComputedStyle(body);
      const sectionsTop =
        body.getBoundingClientRect().top +
        parseFloat(bcs.paddingTop) +
        parseFloat(bcs.borderTopWidth);
      const available = sectionsBottom - sectionsTop;

      // Space consumed between the two sections (gaps + divider). Just secondary.top − primary.bottom:
      // constant regardless of the flex-1 primary's height, since they're adjacent in the column.
      const secondary = secondaryRef.current;
      const overhead = secondary
        ? secondary.getBoundingClientRect().top -
          primary.getBoundingClientRect().bottom
        : parseFloat(bcs.rowGap) || 0;
      geom.current = { available, overhead };

      // Primary's NATURAL content height — bail (keeping the current value) while its list is unmounted.
      const parts = sectionParts(primary);
      if (!parts) return;
      const primaryContent = parts.chrome + parts.rows;

      // Floor the cap at the secondary's heading + h-36 of list, so at rest a full h-36 of rows shows
      // (not h-36 minus the heading). The heading isn't counted toward the h-36.
      const secChrome = secondary ? (sectionParts(secondary)?.chrome ?? 0) : 0;
      setAutoMax(
        Math.max(
          secChrome + PANE_FLOOR,
          Math.round(available - primaryContent - overhead),
        ),
      );
    };

    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(body);
    ro.observe(primary);
    window.addEventListener("resize", compute);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", compute);
    };
  }, [bodyRef, primaryRef, secondaryRef, revalidate]);

  const onPointerDown = (e: React.PointerEvent) => {
    const secondary = secondaryRef.current;
    if (!secondary || e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = secondary.offsetHeight;
    const { available, overhead } = geom.current;
    // Each pane's floor = its heading (free) + at least PANE_FLOOR of list rows, or all rows if fewer.
    // So shrinking keeps h-36 of departures/stops visible without counting the header as taking space.
    // Dragging down shrinks the secondary to its floor; dragging up grows it until the primary hits its.
    const paneFloor = (section: HTMLElement | null) => {
      const parts = section ? sectionParts(section) : null;
      return parts
        ? parts.chrome + Math.min(parts.rows, PANE_FLOOR)
        : PANE_FLOOR;
    };
    const minSecondary = paneFloor(secondary);
    const maxSecondary = Math.max(
      minSecondary,
      available - overhead - paneFloor(primaryRef.current),
    );
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";

    const onMove = (ev: PointerEvent) => {
      const next = startHeight + (startY - ev.clientY);
      const h = Math.round(
        Math.min(maxSecondary, Math.max(minSecondary, next)),
      );
      setSplit({ key: resetKey, h });
    };
    const onUp = () => {
      document.body.style.userSelect = prevSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const secondaryStyle: React.CSSProperties =
    manual != null ? { height: manual } : { maxHeight: autoMax };

  return {
    secondaryStyle,
    dividerProps: { onPointerDown },
    isManual: manual != null,
  };
}
