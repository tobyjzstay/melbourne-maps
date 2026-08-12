import React from "react";

// Max-height (px) for a SECONDARY (bottom) section stacked under a scrolling PRIMARY (top) one — e.g.
// Services under Stops, or Arrivals under Departures. Put it on the secondary section (a shrink-0
// flex-col whose list is flex-1/overflow-y-auto); the section then sizes to its content but never
// taller than this, and the returned value is:
//
//   maxHeight = max(capPx, availableForSections − primaryNaturalContent − rowGap)
//
// So the secondary is normally capped at `capPx`, but the cap lifts to fill whatever space the
// primary's natural content doesn't need — a short primary frees room for a taller secondary, while a
// tall primary keeps it at the cap. With the section also sizing to its own content, the effective
// height is `min(secondaryContent, that)`: never past its content, at the cap when the primary is
// large, past the cap only when the primary is short.
//
// Two things make this stable (no per-frame feedback loop):
//   - availableForSections is measured against the PANEL's fixed max bottom (its offsetParent — an
//     absolute, max-height, content-sized container), NOT the body's live height. The body/panel grow
//     as the secondary grows, so measuring them would feed back into the secondary's own height.
//   - primaryNaturalContent is summed from the primary's rows, NOT read from scrollHeight (which
//     clamps up to clientHeight when the list doesn't overflow, coupling it to the flex-filled box).
//
// `revalidate` should change whenever either section's row count changes, since a constrained list's
// box size — the only thing a ResizeObserver sees — doesn't change when its scroll content does.
export function useSecondaryMaxHeight(
  bodyRef: React.RefObject<HTMLElement | null>,
  primaryRef: React.RefObject<HTMLElement | null>,
  revalidate: unknown,
  capPx = 144,
): number {
  const [maxH, setMaxH] = React.useState(capPx);
  React.useLayoutEffect(() => {
    const body = bodyRef.current;
    const primary = primaryRef.current;
    if (!body || !primary) return;

    const compute = () => {
      // The constraining ancestor: nearest positioned box = the absolute, max-height Panel.
      const panel = body.offsetParent as HTMLElement | null;
      if (!panel) return;
      const pcs = getComputedStyle(panel);
      const panelMax = parseFloat(pcs.maxHeight);
      if (!Number.isFinite(panelMax)) return;
      // Panel is anchored to the viewport top and grows downward, so its top is fixed; its content
      // bottom (fixed max height minus bottom padding/border) is the deepest a section can reach.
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
      const gap = parseFloat(bcs.rowGap) || 0;

      // Primary's NATURAL content height, independent of its (flex-filled, variable) box — sum the
      // rows rather than trusting scrollHeight (see the note above). Bail (keeping the current cap)
      // if the list isn't mounted yet — e.g. the primary is showing a loading spinner — so a
      // momentarily-empty primary can't blow the cap wide open. `revalidate` brings us back once it's in.
      const ol = primary.querySelector("ol");
      if (!ol) return;
      // Chrome = heading + gaps: the section minus the list's box. Box-size-independent.
      const chrome = primary.offsetHeight - ol.offsetHeight;
      const ocs = getComputedStyle(ol);
      let content = parseFloat(ocs.paddingTop) + parseFloat(ocs.paddingBottom);
      for (const child of Array.from(ol.children)) {
        content += (child as HTMLElement).offsetHeight;
      }
      const primaryContent = chrome + content;

      const available = sectionsBottom - sectionsTop;
      setMaxH(Math.max(capPx, Math.round(available - primaryContent - gap)));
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
  }, [bodyRef, primaryRef, capPx, revalidate]);
  return maxH;
}
