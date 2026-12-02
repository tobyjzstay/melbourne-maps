import React from "react";
import { isCompact } from "../hooks/useLayoutMode";

// Rows the auxiliary lists (Connections, Platforms) show before scrolling, in every layout. Each list applies
// it in its own row unit (24/32px list rows vs the smaller route-icon rows).
export const MAX_LIST_ROWS = 5;

// List-row heights (min-h-8 py-1 compact:min-h-6 compact:py-0.5): 32px on the mobile sheet, 24px on
// desktop/tablet. The floors count whole rows, so a wrong unit clips "5 rows". CSS twin: --list-row-h /
// --list-rows in app/globals.css (the `list-placeholder` utility). Keep in step.
const LIST_ROW_H = 24;
const LIST_ROW_H_MOBILE = 32;

// Minimum list height (px) a pane keeps when the divider shrinks it: MAX_LIST_ROWS rows, heading not counted,
// or fewer if the list has fewer. A function because the row height follows the pointer, not the width: a
// touch tablet renders 32px rows in the side panel, where a fixed 120 would be 3.75 rows.
export const listFloor = () =>
  MAX_LIST_ROWS * (isCompact() ? LIST_ROW_H : LIST_ROW_H_MOBILE);
// The mobile sheet's "mid" snap: always the 32px unit, as the sheet only exists below md, where nothing is
// compact. See ResponsiveLayout.
export const PANE_FLOOR_MOBILE = MAX_LIST_ROWS * LIST_ROW_H_MOBILE; // 160 (5 × 32)

// A section's box-independent sizes: `chrome` (the section minus its list) and `rows` (summed row heights).
// Null while the list isn't mounted. Summed because scrollHeight clamps up to the flex-filled box.
function sectionParts(
  section: HTMLElement,
): { chrome: number; rows: number } | null {
  const ol = section.querySelector("ol");
  if (!ol) return null;
  const chrome = section.offsetHeight - ol.offsetHeight;
  const listStyle = getComputedStyle(ol);
  let rows =
    parseFloat(listStyle.paddingTop) + parseFloat(listStyle.paddingBottom);
  for (const child of Array.from(ol.children)) {
    rows += (child as HTMLElement).offsetHeight;
  }
  return { chrome, rows };
}

type Result = {
  // Max height (px) for an expanded alerts accordion above the primary: the space left once both panes keep
  // their floors, so it scrolls rather than squeezing the primary. Null while unmeasured or with none mounted.
  alertsMax: number | null;
  // False when the panes' content fits, so a drag would do nothing: the caller renders a plain gap instead.
  canResize: boolean;
  dividerProps: { onPointerDown: (e: React.PointerEvent) => void };
  // The caller uses this to stop auto-recentering.
  isManual: boolean;
  // Undefined in Auto mode (the section keeps flex-1); in Manual mode an explicit height, so the panes'
  // combined height stays fixed.
  primaryStyle: React.CSSProperties | undefined;
  secondaryStyle: React.CSSProperties;
};

// Layout controller for a primary (top) + secondary (bottom) split in the info panel, with a draggable divider.
//
//   - Auto: the secondary's list is floored at listFloor() but lifts to fill space the primary's content
//     doesn't need: `max(secondaryHeading + listFloor(), available − primaryContent − overhead)`.
//   - Manual: once dragged, the combined height is locked at drag start and the divider only redistributes
//     it, so the panel never resizes. Not persisted; resets to Auto when `resetKey` changes.
//
// No per-frame feedback loop: `available` is measured against the panel's fixed max bottom (its offsetParent),
// not the body's live height, and content is summed rather than read from scrollHeight. Change `revalidate`
// with either list's row count or the primary's loading state; a ResizeObserver only sees box size.
export function useResizableSecondary(
  bodyRef: React.RefObject<HTMLElement | null>,
  primaryRef: React.RefObject<HTMLElement | null>,
  secondaryRef: React.RefObject<HTMLElement | null>,
  revalidate: unknown,
  resetKey: unknown,
  // The expanded alerts accordion, measured so its cap (`alertsMax`) leaves the panes their floors.
  alertsRef?: React.RefObject<HTMLElement | null>,
): Result {
  const [autoMax, setAutoMax] = React.useState(listFloor());
  const [alertsMax, setAlertsMax] = React.useState<number | null>(null);
  const [resizable, setResizable] = React.useState(false);
  // Tagged with the selection it was made for, so it reads back as null (Auto) when the selection changes,
  // with no reset effect. `total`/`overhead` are captured at drag start: primary = total − overhead − secondary.
  const [split, setSplit] = React.useState<{
    h: number;
    key: unknown;
    overhead: number;
    total: number;
  }>();
  const manual = split && split.key === resetKey ? split : null;
  // Read by the non-reactive drag handler to clamp the drag.
  const geom = React.useRef({ available: 0, overhead: 0 });

  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    const primary = primaryRef.current;
    if (!body || !primary) return;

    const compute = () => {
      // The nearest positioned box is the absolute, max-height Panel, anchored to the viewport top: its content
      // bottom is a stable reference that doesn't move as the panel grows.
      const panel = body.offsetParent as HTMLElement | null;
      if (!panel) return;
      const panelStyle = getComputedStyle(panel);
      const panelMax = parseFloat(panelStyle.maxHeight);
      if (!Number.isFinite(panelMax)) return;
      const sectionsBottom =
        panel.getBoundingClientRect().top +
        panelMax -
        parseFloat(panelStyle.paddingBottom) -
        parseFloat(panelStyle.borderBottomWidth);

      const bodyStyle = getComputedStyle(body);
      // From the primary's top, not the body's, so content above it (an alerts accordion, the debug pre) is
      // excluded from the space the panes share.
      const sectionsTop = primary.getBoundingClientRect().top;
      // The body's content box ends above the panel's content bottom by the bottom padding/border of each
      // ancestor up to the panel (the body, and for the departures board its wrapping panel body). Without this,
      // `available` runs long (by the body's 8px paddingBottom) and the primary scrolls with room to spare.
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

      // Gaps + divider between the sections: constant whatever the flex-1 primary's height.
      const secondary = secondaryRef.current;
      const overhead = secondary
        ? secondary.getBoundingClientRect().top -
          primary.getBoundingClientRect().bottom
        : parseFloat(bodyStyle.rowGap) || 0;
      geom.current = { available, overhead };

      // Bail (keeping the current value) while the primary's list is unmounted.
      const parts = sectionParts(primary);
      if (!parts) return;
      const primaryContent = parts.chrome + parts.rows;

      // Floored at heading + listFloor(), so at rest a full floor of rows shows below the heading.
      const secParts = secondary ? sectionParts(secondary) : null;
      const secChrome = secParts?.chrome ?? 0;
      setAutoMax(
        Math.max(
          secChrome + listFloor(),
          Math.round(available - primaryContent - overhead),
        ),
      );

      // Resizable only if the panes' content overflows the space beyond each pane's floor. Measured with the plain
      // rowGap, not the divider's footprint, so the decision doesn't flip-flop as the divider shows/hides.
      const secContent = secParts ? secParts.chrome + secParts.rows : 0;
      const secFloor = secParts
        ? secChrome + Math.min(secParts.rows, listFloor())
        : 0;
      const priFloor = parts.chrome + Math.min(parts.rows, listFloor());
      const rowGap = parseFloat(bodyStyle.rowGap) || 0;
      const minSecondary = Math.max(
        secFloor,
        available - rowGap - primaryContent,
      );
      const maxSecondary = Math.min(secContent, available - rowGap - priFloor);
      setResizable(maxSecondary - minSecondary >= 1);

      // The accordion's cap is its current height plus the split's slack beyond the floors. The current height
      // cancels out (a taller accordion shrinks `available` by as much), so this is stable frame-to-frame. Plain
      // `rowGap`, not `overhead`, for the pane gap: `overhead` includes the divider, which shows only when
      // `resizable`, which depends on this cap: accordion grows → divider hides → gap shrinks → accordion grows.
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
    // Lock the sections' combined height (primary top → secondary bottom) at drag start; the primary grows
    // exactly as the secondary shrinks.
    const total =
      secondary.getBoundingClientRect().bottom -
      primary.getBoundingClientRect().top;
    // Floor: heading + listFloor() of rows, or all rows if fewer. Content: heading + every row.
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
    // Redistribute only overflow, never leaving blank space: neither pane grows past its content or shrinks
    // below its floor. When both contents fit the locked total, the range collapses and the divider does nothing.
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
  // Manual: the rest of the locked total, flex-none so the explicit height overrides flex-1.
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
    // Keep the handle while a manual split is in effect, even if content later fits.
    canResize: resizable || manual != null,
    alertsMax,
  };
}
