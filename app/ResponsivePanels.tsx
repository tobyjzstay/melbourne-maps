import { Feed } from "@/types/feed";
import React from "react";
import { BottomSheet, Snap } from "./BottomSheet";
import { Filters } from "./filters";
import { Information } from "./information";
import { FloatingSearch } from "./FloatingSearch";
import { FleetInformation } from "./information/FleetInformation";
import { StationInformation } from "./information/StationInformation";
import { PANE_FLOOR_MOBILE } from "./information/useResizableSecondary";
import { Selected, SelectedContext } from "./maps";
import { SheetContext } from "./SheetContext";
import { useLayoutMode } from "./useLayoutMode";

// Chooses the panel layout by screen size:
//   desktop — two floating cards, exactly as before
//   tablet  — one left side panel: Filters until something is selected, then its details view
//   mobile  — a drag-up bottom sheet (peek / half / full) with the same auto-switch model
// Selecting a route/stop/vehicle auto-shows its details; each details view has its own close button
// (in the header, by Focus) that deselects → back to Filters, in every mode.
export function ResponsivePanels({ selected }: { selected: Selected }) {
  const mode = useLayoutMode();
  const someSelected = Object.values(selected).some(Boolean);

  // Mobile sheet position. Raise the sheet to mid whenever the map focuses something: a new selection,
  // or a focus/pan/fly action (Focus button, tapping a stop/service row), bumps focusNonce (see
  // SelectedContext). Always to mid — full collapses to mid too, so the focused feature on the map is
  // visible — and the BottomSheet animates from the current snap. A background trip-sync (a followed
  // vehicle rolling onto a new trip) does NOT bump focusNonce, so it won't yank the sheet. Done at render
  // time (not an effect) so it reacts without an extra pass.
  const { focusNonce } = React.useContext(SelectedContext);
  const [snap, setSnap] = React.useState<Snap>("peek");
  const [prevNonce, setPrevNonce] = React.useState(focusNonce);
  if (focusNonce !== prevNonce) {
    setPrevNonce(focusNonce);
    if (someSelected) setSnap("half");
  }

  // The single open mode + the single open route within it. One source of truth for every layout — the
  // desktop/tablet single-open accordion and the mobile drill-in pages (mode → route variants) all read it.
  // Owned here because ResponsivePanels re-renders but never remounts on resize, so the state persists when
  // the layout changes: a mode/route open on desktop stays open when resized to the mobile page, and vice
  // versa. It also persists behind a selection (like the desktop filters card). null → the main list.
  const [openMode, setOpenMode] = React.useState<Feed | null>(null);
  // Only one route expands at a time. Cleared whenever the open mode changes — a route belongs to one mode,
  // so leaving/entering a mode drops any drilled route.
  const [openRoute, setOpenRoute] = React.useState<string | null>(null);
  const onOpenMode = React.useCallback((feed: Feed | null) => {
    setOpenMode(feed);
    setOpenRoute(null);
  }, []);
  const filterNav = {
    openMode,
    onOpenMode,
    openRoute,
    onOpenRoute: setOpenRoute,
  };

  // Let deep panel children drive the mobile sheet: `raise` (search → full), `remeasure` (Filters toggle
  // row → grow/shrink the sheet in sync with its own animation, keeping the search anchored). growNonce is
  // bumped by remeasure and passed to BottomSheet, which then re-tracks its height for a moment. Both are
  // no-ops off mobile (the tablet/desktop panels are already full-height).
  const [growNonce, setGrowNonce] = React.useState(0);
  const sheetCtx = React.useMemo(
    () => ({
      raise: () => mode === "mobile" && setSnap("full"),
      remeasure: () => mode === "mobile" && setGrowNonce((n) => n + 1),
    }),
    [mode],
  );

  if (mode === "desktop") {
    return (
      <SheetContext.Provider value={sheetCtx}>
        {/* One top flex row so the left panel, the search and the right panel are layout-aware: the panels
            are fixed-width (shrink-0); the search (FloatingSearch, flex-1) fills the gap and shrinks as the
            window narrows or a right panel appears. pointer-events-none lets map clicks through the gaps. */}
        <div className="pointer-events-none absolute inset-x-(--panel-gap) top-(--panel-gap) z-10 flex items-start gap-2">
          {/* Always reserve the left-panel slot (w-80), even before Filters has data (it returns null
              until routes load), so the search doesn't shift left while the panel is missing — mirrors
              the right-panel slot below. */}
          <div className="w-(--panel-width) shrink-0">
            <Filters {...filterNav} />
          </div>
          <FloatingSearch />
          {/* Always reserve the right-panel slot (w-80), even when empty, so the search's width and
              position stay fixed whether or not something is selected. */}
          <div className="w-(--panel-width) shrink-0">
            <Information selected={selected} />
            {selected.station && (
              <StationInformation station={selected.station} />
            )}
            {selected.fleet && !selected.trip && (
              <FleetInformation fleet={selected.fleet} />
            )}
          </div>
        </div>
      </SheetContext.Provider>
    );
  }

  // Merged (tablet + mobile): the details view for the current selection, else the filter list.
  const details = selected.station ? (
    <StationInformation station={selected.station} bare />
  ) : selected.fleet && !selected.trip ? (
    <FleetInformation fleet={selected.fleet} bare />
  ) : someSelected ? (
    <Information selected={selected} bare />
  ) : null;

  // Tablet + mobile share ONE BottomSheet (side panel vs drag-up sheet by variant) so the merged content
  // instance is reused — not remounted — when resizing across the two; only the variant and Filters'
  // drillIn change. Mid snap (sheet only) = a measured base + this allowance, PRE-computed (BottomSheet
  // never measures the async list) so it doesn't resize when content loads. Sized to whole rows:
  //   details — PANE_FLOOR_MOBILE (5 rows of 32px (mobile min-h-8)) + list padding (~8). NO section chrome:
  //     the sheet measures the mid base at the LIST's top, so the heading/tab bar (one row OR two, when the
  //     tabs + source badge wrap) is already in the base and never eats into these 5 rows.
  //   filters — 4 zones (the mode list sits right under the header, so it gets the full allowance)
  //   mode page — a filters view too, so it matches the MAIN filters' mid height: same 4 zones PLUS the
  //     header delta, since its header (mode pictogram + name) is ~80px shorter than the main FilterHeader
  //     (app title + the toggle row that wraps the rail selector onto a second line). Keeps the sheet from
  //     resizing when you drill in — measured 151px vs 71px across 360–414px widths.
  const FILTER_HEADER_DELTA = 80;
  const halfExtra = details
    ? PANE_FLOOR_MOBILE + 8
    : openMode
      ? 4 * 48 + FILTER_HEADER_DELTA
      : 4 * 48;
  return (
    <SheetContext.Provider value={sheetCtx}>
      {/* Tablet only — centred right of the side panel, self-positioning. Mobile's search lives inside the
          sheet (Filters), so the floating one must not mount here: it isn't merely hidden, it would build
          a SECOND search index over the whole stop/route map alongside the sheet's. Gating here rather
          than returning null inside FloatingSearch keeps the layout-mode read in one place. */}
      {mode === "tablet" && <FloatingSearch />}
      <BottomSheet
        variant={mode === "mobile" ? "sheet" : "panel"}
        snap={snap}
        onSnapChange={setSnap}
        halfExtra={halfExtra}
        growNonce={growNonce}
        // Drives the sheet's height animation: switching between filters and the details view glides between
        // their mid heights. The mode page is still the filters view (same height), so it doesn't animate.
        contentKey={details ? "details" : "filters"}
      >
        {details ?? <Filters bare drillIn={mode === "mobile"} {...filterNav} />}
      </BottomSheet>
    </SheetContext.Provider>
  );
}
