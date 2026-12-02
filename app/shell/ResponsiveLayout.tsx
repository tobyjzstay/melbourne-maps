import type { Route } from "@/types/route";
import { Feed } from "@/types/feed";
import React from "react";
import { BottomSheet, Snap } from "./BottomSheet";
import { Panel } from "../components/Panel";
import { FilterNavContext } from "../FilterNavContext";
import { cn } from "../lib/cn";
import { Filters } from "../filters";
import { FloatingSearch } from "./FloatingSearch";
import { FabRail, FloatingFabRail } from "./FabRail";
import { SearchPortal } from "./SearchPortal";
import { Information } from "../information";
import { FleetInformation } from "../information/FleetInformation";
import { StationInformation } from "../information/StationInformation";
import { PANE_FLOOR_MOBILE } from "../information/useResizableSecondary";
import { Selected, SelectedContext } from "../map/maps";
import { SheetContext } from "../SheetContext";
import { useLayoutMode, useTallEnough } from "../hooks/useLayoutMode";

export function ResponsiveLayout({ selected }: { selected: Selected }) {
  const mode = useLayoutMode();
  const tallEnough = useTallEnough();
  const someSelected = Object.values(selected).some(Boolean);

  const { focusNonce } = React.useContext(SelectedContext);
  const [snap, setSnap] = React.useState<Snap>("peek");
  const [prevNonce, setPrevNonce] = React.useState(focusNonce);
  if (focusNonce !== prevNonce) {
    setPrevNonce(focusNonce);
    if (someSelected) setSnap("half");
  }

  const [openMode, setOpenMode] = React.useState<Feed | null>(null);
  const [openRoute, setOpenRoute] = React.useState<string | null>(null);
  const onOpenMode = React.useCallback((feed: Feed | null) => {
    setOpenMode(feed);
    setOpenRoute(null);
  }, []);
  // An element rather than a ref: FloatingFabRail watches it for room in the bottom-right corner, and
  // crossing the tablet breakpoint replaces it. Same shape as `searchSlot`.
  const [rightPanel, setRightPanel] = React.useState<HTMLDivElement | null>(
    null,
  );
  // Owned here because the one search outlives every layout: it moves between slots rather than being
  // re-created (see SearchPortal).
  const [searchFocused, setSearchFocused] = React.useState(false);
  const [searchSlot, setSearchSlot] = React.useState<HTMLDivElement | null>(
    null,
  );
  // For the map's fit padding. A state-backed ref object so FloatingSearch's measuring effect re-runs
  // once the portaled bar lands in the slot.
  const searchBarRef = React.useRef<HTMLDivElement | null>(null);

  const filterNav = {
    openMode,
    onOpenMode,
    openRoute,
    onOpenRoute: setOpenRoute,
  };

  // Opens a route from an information-panel route badge (see IconBadge). Its row exists only inside its
  // expanded mode section, so the mode opens too. The raw setOpenMode: onOpenMode clears openRoute.
  const revealRoute = React.useCallback((route: Route) => {
    setOpenMode(route.feed ?? (String(route.type) as Feed));
    setOpenRoute(route.id);
  }, []);
  // Desktop only: the smaller layouts would have to swap out the panel the badge was clicked in.
  const filterNavCtx = React.useMemo(
    () => ({ revealRoute: mode === "desktop" ? revealRoute : null }),
    [mode, revealRoute],
  );

  const [growNonce, setGrowNonce] = React.useState(0);
  const sheetCtx = React.useMemo(
    () => ({
      raise: () => mode === "mobile" && setSnap("full"),
      remeasure: () => mode === "mobile" && setGrowNonce((n) => n + 1),
    }),
    [mode],
  );

  // `bare` folds Stops and Services into one tabbed view; otherwise they stack. That depends on vertical
  // room, not layout: stacked needs ~450px for a route and ~530px for a vehicle (image, chips, banner)
  // before the top list drops under its 120px floor (see STACK_MIN_HEIGHT in useLayoutMode). `fill`
  // stretches it to the pinned tablet side panel; desktop cards size to their content.
  const selectionPanel = (bare: boolean, fill = false) =>
    selected.station ? (
      <StationInformation bare={bare} fill={fill} station={selected.station} />
    ) : selected.fleet && !selected.trip ? (
      <FleetInformation bare={bare} fill={fill} fleet={selected.fleet} />
    ) : someSelected ? (
      <Information bare={bare} fill={fill} selected={selected} />
    ) : null;

  // Mobile is always tabbed: the sheet's snap heights are measured against that layout (halfExtra is
  // built from PANE_FLOOR_MOBILE).
  const details = selectionPanel(true);
  const stacked = tallEnough;

  const FILTER_HEADER_DELTA = 80;
  const halfExtra = details
    ? PANE_FLOOR_MOBILE + 8
    : openMode
      ? 4 * 48 + FILTER_HEADER_DELTA
      : 4 * 48;

  return (
    <FilterNavContext.Provider value={filterNavCtx}>
      <SheetContext.Provider value={sheetCtx}>
        {/* The one search for every layout, placed into whichever slot the layout offers. Rendered
        unconditionally at a fixed position in this tree, which keeps it alive across a breakpoint. */}
        <SearchPortal
          barRef={searchBarRef}
          className={mode === "mobile" ? undefined : "select-text"}
          fill={mode === "mobile" && searchFocused}
          focused={searchFocused}
          setFocused={setSearchFocused}
          target={searchSlot}
        />
        {mode !== "mobile" && (
          <FloatingSearch barRef={searchBarRef} slotRef={setSearchSlot} />
        )}
        {mode === "mobile" ? (
          <BottomSheet
            // Only mobile has a sheet edge to ride; the panel layouts use FloatingFabRail below.
            aside={<FabRail />}
            contentKey={details ? "details" : "filters"}
            growNonce={growNonce}
            halfExtra={halfExtra}
            onSnapChange={setSnap}
            snap={snap}
          >
            {details ?? (
              <Filters
                bare
                drillIn
                searchFocused={searchFocused}
                searchSlotRef={setSearchSlot}
                {...filterNav}
              />
            )}
          </BottomSheet>
        ) : (
          /* Desktop and tablet share this row and so the <Filters /> instance below it, which survives
          narrowing past lg.

          desktop: pinned at the top, items-start, so each card sizes to its content; a second card on
          the right holds the selection.
          tablet: pinned top and bottom, items-stretch, one panel filling the viewport (two panels plus
          the search would need 688px at 840px), so the selection replaces the filters. */
          <>
            <div
              className={cn(
                "pointer-events-none absolute inset-x-(--panel-gap) top-(--panel-gap) z-10 flex gap-2",
                mode === "desktop"
                  ? "items-start"
                  : "bottom-(--panel-gap) items-stretch",
              )}
            >
              {/* Reserved even before Filters has data, so the search doesn't shift. */}
              <div className="w-(--panel-width) shrink-0">
                {/* Tablet shows the selection in place of the filters, in its tabbed form. */}
                {mode === "tablet" && someSelected ? (
                  stacked ? (
                    // Stacked sections bring their own <Panel>.
                    selectionPanel(false, true)
                  ) : (
                    // Tabbed: the merged view is bare, so the surface comes from here.
                    <Panel
                      className="pointer-events-auto flex h-full w-(--panel-width) shrink-0 flex-col overflow-hidden"
                      flow
                    >
                      {details}
                    </Panel>
                  )
                ) : (
                  <Filters
                    // Too short to expand a mode inline (ten collapsed headers are 480px), so
                    // drill in, as mobile does.
                    drillIn={!stacked}
                    searchFocused={searchFocused}
                    {...filterNav}
                  />
                )}
              </div>
              {/* The search isn't in this row; the single instance above clears these
              panels with its insets. */}
              <div className="flex-1" />
              {/* Always reserved, so the search's width and position don't change with the selection. */}
              {mode === "desktop" && (
                <div className="w-(--panel-width) shrink-0" ref={setRightPanel}>
                  {stacked ? (
                    <>
                      <Information selected={selected} />
                      {selected.station && (
                        <StationInformation station={selected.station} />
                      )}
                      {selected.fleet && !selected.trip && (
                        <FleetInformation fleet={selected.fleet} />
                      )}
                    </>
                  ) : (
                    someSelected && (
                      <Panel
                        className="pointer-events-auto flex w-(--panel-width) shrink-0 flex-col overflow-hidden"
                        flow
                      >
                        {details}
                      </Panel>
                    )
                  )}
                </div>
              )}
            </div>
            {/* Outside the panel row, which is pinned to the top on desktop and can't reach the
            corner. Only desktop's selection panel can crowd it; tablet's selection is in the left
            panel. */}
            <FloatingFabRail panel={mode === "desktop" ? rightPanel : null} />
          </>
        )}
      </SheetContext.Provider>
    </FilterNavContext.Provider>
  );
}
