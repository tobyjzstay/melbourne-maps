import React from "react";
import { isCompact } from "../hooks/useLayoutMode";

// The most rows the auxiliary lists (Connections, Platforms) show before scrolling — the same cap in
// every layout (desktop section / merged tab), so those sections stay compact. Each list applies it in
// its own row unit (24/32px list rows vs the smaller route-icon rows).
export const MAX_LIST_ROWS = 5;

// List-row heights the pane floors below are sized in: list rows floor at min-h-8 py-1 compact:min-h-6 compact:py-0.5
// — 32px on the mobile sheet, 24px on desktop/tablet (see SearchBar / RouteRow / Platforms). The floors
// count whole rows, so each layout must use the height it actually renders — otherwise "5 rows" clips.
// The CSS twin of these three is --list-row-h / --list-rows in app/globals.css (used by the
// `list-placeholder` utility, which sizes a section's pre-render spinner to a full list). Keep in step.
const LIST_ROW_H = 24;
const LIST_ROW_H_MOBILE = 32;

// Minimum list height (px) each pane keeps when the divider shrinks it: MAX_LIST_ROWS rows (the heading
// sits on top for free and isn't counted). A pane's list may go below this only when it has fewer rows —
// so shrinking never leaves a list scrolling below the floor, nor adds a scrollbar to one that fits.
//
// A function, not a constant, because the row height it counts follows the POINTER and not the width: a
// touch tablet renders 32px rows in the same side panel a mouse gets 24px rows in, so a fixed 120 would
// be 3.75 rows there and "5 rows" would clip. Read at call time (the effects below re-run on resize and
// on selection), which is when the panel is being laid out anyway.
export const listFloor = () =>
  MAX_LIST_ROWS * (isCompact() ? LIST_ROW_H : LIST_ROW_H_MOBILE);
// The same 5-row allowance for the mobile sheet's "mid" snap. Always the 32px unit — the sheet only
// exists below md, where nothing is compact. See ResponsiveLayout.
export const PANE_FLOOR_MOBILE = MAX_LIST_ROWS * LIST_ROW_H_MOBILE; // 160 (5 × 32)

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
  // Max height (px) for an expanded alerts accordion rendered ABOVE the primary (passed as `alertsRef`):
  // the space that's left once both panes keep their floors. Cap the accordion here and let it scroll, so
  // it grows to take the room the panes don't need but never squeezes the primary below its floor. null
  // while unmeasured or when no accordion is mounted.
  alertsMax: number | null;
  // Whether a drag would actually redistribute space (the two panes' content overflows what fits). When
  // false there's nothing to resize, so the caller renders a plain gap in place of the draggable handle.
  canResize: boolean;
  // Spread onto the divider handle rendered between the two sections.
  dividerProps: { onPointerDown: (e: React.PointerEvent) => void };
  // True once the user has dragged the divider — the caller uses this to stop auto-recentering.
  isManual: boolean;
  // Spread onto the PRIMARY section element (a flex-1 flex-col). In Auto mode it's undefined (the
  // section keeps its flex-1 class); in Manual mode it's an explicit height so the two panes' combined
  // height stays fixed — dragging only redistributes, never changes the panel's total height.
  primaryStyle: React.CSSProperties | undefined;
  // Spread onto the secondary section element (a shrink-0 flex-col whose list is flex-1/overflow-y-auto).
  secondaryStyle: React.CSSProperties;
};

// Layout controller for a PRIMARY (top) + SECONDARY (bottom) split inside the info panel, with a
// draggable divider between them. Two modes:
//
//   - Auto (default): the secondary's list is capped at h-36 (the heading sits on top, uncounted) but
//     the cap lifts to fill any space the primary's natural content doesn't need — `maxHeight =
//     max(secondaryHeading + h-36, available − primaryContent − overhead)` — while still sizing to its
//     own content. A short primary frees room for a taller secondary; a tall primary keeps it at h-36.
//   - Manual: once the divider is dragged, the two sections' combined height is LOCKED (captured at
//     drag start) and the divider only redistributes it — the secondary gets a fixed `height` and the
//     primary gets `total − overhead − secondary`, so the panel's overall height never changes. The
//     chosen split is ephemeral React state — never persisted, and it resets to Auto whenever
//     `resetKey` changes (a new selection).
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
  // The currently-expanded alerts accordion, if any — measured so its cap (`alertsMax`) leaves the panes
  // their floors. Pass null when no accordion is open.
  alertsRef?: React.RefObject<HTMLElement | null>,
): Result {
  const [autoMax, setAutoMax] = React.useState(listFloor());
  const [alertsMax, setAlertsMax] = React.useState<number | null>(null);
  // Whether the two panes overflow the available space — i.e. dragging the divider can redistribute
  // something. Recomputed alongside autoMax; the caller hides the handle (plain gap) when false.
  const [resizable, setResizable] = React.useState(false);
  // The manual split is intentionally not stored anywhere: it's tagged with the selection it was made
  // for, so it reads back as null (Auto) the moment the selection changes — no reset effect needed.
  // `total`/`overhead` are captured at drag start: the two sections' combined height is LOCKED, so the
  // divider only redistributes it (primary = total − overhead − secondary) and the panel never resizes.
  const [split, setSplit] = React.useState<{
    h: number;
    key: unknown;
    overhead: number;
    total: number;
  }>();
  const manual = split && split.key === resetKey ? split : null;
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
      // The resizable area starts at the PRIMARY section's top, not the body's — so any content rendered
      // above it (an expanded alerts accordion, the debug pre) is naturally excluded from the space the
      // two panes share, without the hook needing to know about it. With the primary as the body's first
      // child this equals the old body-content top.
      const sectionsTop = primary.getBoundingClientRect().top;
      // The sections live in the body's content box, which — with the panel at max height — ends ABOVE
      // the panel's content bottom by the bottom padding/border of the body and of every ancestor up to
      // the panel (each is a bottom-flush flex-1 child: the body, and for the nested departures board its
      // wrapping panel body too). Subtract them, or `available` runs long (e.g. by the body's 8px
      // paddingBottom) and the secondary's cap over-reserves — scrolling the primary with room to spare.
      let gapBelow = 0;
      for (
        let el: HTMLElement | null = body;
        el && el !== panel;
        el = el.parentElement
      ) {
        const cs = getComputedStyle(el);
        gapBelow +=
          parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth);
      }
      const available = sectionsBottom - sectionsTop - gapBelow;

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
      const secParts = secondary ? sectionParts(secondary) : null;
      const secChrome = secParts?.chrome ?? 0;
      setAutoMax(
        Math.max(
          secChrome + listFloor(),
          Math.round(available - primaryContent - overhead),
        ),
      );

      // Is there anything to resize? The two panes' natural content must overflow the space available
      // WITH A PLAIN GAP between them (rowGap — deliberately not the divider's own footprint, so the
      // decision doesn't flip-flop as the divider is shown/hidden), beyond each pane's floor. When it
      // all fits, dragging is a no-op — the caller renders a plain gap instead of a draggable handle.
      const secContent = secParts ? secParts.chrome + secParts.rows : 0;
      const secFloor = secParts
        ? secChrome + Math.min(secParts.rows, listFloor())
        : 0;
      const priFloor = parts.chrome + Math.min(parts.rows, listFloor());
      const rowGap = parseFloat(bcs.rowGap) || 0;
      const minSecondary = Math.max(
        secFloor,
        available - rowGap - primaryContent,
      );
      const maxSecondary = Math.min(secContent, available - rowGap - priFloor);
      setResizable(maxSecondary - minSecondary >= 1);

      // An expanded accordion above the primary can grow until the panes hit their floors: its cap is its
      // CURRENT height plus the slack the split has beyond those floors. The current height cancels out
      // algebraically (a taller accordion pushes the primary down, shrinking `available` by the same
      // amount), so this is stable frame-to-frame and independent of the accordion's own content.
      // Use the plain `rowGap`, NOT the measured `overhead`, for the pane gap here: `overhead` includes the
      // divider's footprint when it's shown, and the divider is shown only when `resizable` — which depends
      // on `available`, which this cap sets via the accordion's height. Feeding the divider-inclusive gap
      // back in couples the two into a feedback loop (accordion grows → divider hides → gap shrinks →
      // accordion grows again), the same flip-flop the `resizable` decision above avoids with `rowGap`.
      const alerts = alertsRef?.current;
      if (alerts) {
        const slack = available - priFloor - rowGap - secFloor;
        setAlertsMax(
          Math.max(
            listFloor(),
            Math.round(alerts.getBoundingClientRect().height + slack),
          ),
        );
      } else {
        setAlertsMax(null);
      }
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
  }, [bodyRef, primaryRef, secondaryRef, alertsRef, revalidate]);

  const onPointerDown = (e: React.PointerEvent) => {
    const secondary = secondaryRef.current;
    const primary = primaryRef.current;
    if (!secondary || !primary || e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = secondary.offsetHeight;
    const { overhead } = geom.current;
    // Lock the two sections' combined height (their span, top of primary → bottom of secondary) at
    // drag start. Dragging redistributes within this fixed total, so the panel's overall height — and
    // the primary, which grows exactly as the secondary shrinks — never changes.
    const total =
      secondary.getBoundingClientRect().bottom -
      primary.getBoundingClientRect().top;
    // Each pane's floor = its heading (free) + at least listFloor() of list rows, or all rows if fewer,
    // so shrinking keeps h-36 of list visible. Its content = the full natural height (heading + rows).
    const paneFloor = (section: HTMLElement | null) => {
      const parts = section ? sectionParts(section) : null;
      return parts
        ? parts.chrome + Math.min(parts.rows, listFloor())
        : listFloor();
    };
    const paneContent = (section: HTMLElement | null) => {
      const parts = section ? sectionParts(section) : null;
      return parts ? parts.chrome + parts.rows : Infinity;
    };
    // Redistribute only OVERFLOW — never leave blank space. The secondary can't grow past its own
    // content, and can't shrink so far that the primary would grow past ITS content; each also keeps
    // its floor. When the two contents already fit within the locked total, this range collapses (no
    // overflow to move) and the divider does nothing.
    const minSecondary = Math.max(
      paneFloor(secondary),
      total - overhead - paneContent(primary),
    );
    const maxSecondary = Math.min(
      paneContent(secondary),
      total - overhead - paneFloor(primary),
    );
    if (maxSecondary - minSecondary < 1) return;
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";

    const onMove = (ev: PointerEvent) => {
      const next = startHeight + (startY - ev.clientY);
      const h = Math.round(
        Math.min(maxSecondary, Math.max(minSecondary, next)),
      );
      setSplit({ key: resetKey, h, total, overhead });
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

  const secondaryStyle: React.CSSProperties = manual
    ? { height: manual.h }
    : { maxHeight: autoMax };
  // In Manual mode the primary takes the rest of the locked total (flex-none so the explicit height
  // sticks, overriding its flex-1 class); in Auto mode it stays flex-1.
  const primaryStyle: React.CSSProperties | undefined = manual
    ? {
        height: Math.max(0, manual.total - manual.overhead - manual.h),
        flex: "0 0 auto",
      }
    : undefined;

  return {
    primaryStyle,
    secondaryStyle,
    dividerProps: { onPointerDown },
    isManual: manual != null,
    // Keep the handle while a manual split is in effect (the user set it), even if content later fits.
    canResize: resizable || manual != null,
    alertsMax,
  };
}
