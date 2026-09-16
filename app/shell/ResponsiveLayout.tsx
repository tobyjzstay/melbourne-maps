import { Feed } from "@/types/feed";
import { Route } from "@/types/gtfs";
import React from "react";
import { BottomSheet, Snap } from "./BottomSheet";
import { Panel } from "../components/Panel";
import { FilterNavContext } from "../FilterNavContext";
import { cn } from "../lib/cn";
import { Filters } from "../filters";
import { FloatingSearch } from "./FloatingSearch";
import { FloatingLocateFab, LocateFab } from "./LocateFab";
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
  // Vertical room to stack the information sections — see selectionPanel below.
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
  // The desktop right-hand panel column, as an ELEMENT rather than a ref: the locate button watches it
  // to decide whether the bottom-right corner still has room, and a ref would hide the fact that
  // crossing the tablet breakpoint replaces it (see FloatingLocateFab). Same shape as `searchSlot`.
  const [rightPanel, setRightPanel] = React.useState<HTMLDivElement | null>(
    null,
  );
  // The app's ONE search: its focus, and the slot the current layout wants it in. Both live here
  // because the search outlives every layout — it is moved between slots rather than re-created (see
  // SearchPortal), so neither the panel hosting it nor the search itself is the right owner.
  const [searchFocused, setSearchFocused] = React.useState(false);
  const [searchSlot, setSearchSlot] = React.useState<HTMLDivElement | null>(
    null,
  );
  // The search's input row, for the map's fit padding. A state-backed ref object so FloatingSearch's
  // measuring effect re-runs once the portaled bar has actually landed in the slot.
  const searchBarRef = React.useRef<HTMLDivElement | null>(null);

  const filterNav = {
    openMode,
    onOpenMode,
    openRoute,
    onOpenRoute: setOpenRoute,
  };

  // Open a route from OUTSIDE the panel — an information-panel route badge (see IconBadge). A route row
  // only exists inside its expanded mode section, so the mode has to open too. Uses the raw setOpenMode,
  // not onOpenMode: that one clears openRoute, which is right when the user collapses a mode by hand but
  // would undo the line below.
  const revealRoute = React.useCallback((route: Route) => {
    setOpenMode(route.feed ?? (String(route.route_type) as Feed));
    setOpenRoute(route.route_id);
  }, []);
  // Desktop only, at the user's direction: the smaller layouts would have to swap the panel the badge
  // was clicked in for the filters, losing the selection behind it.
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

  // The selection's panel. `bare` folds Stops and Services into ONE tabbed view; otherwise they stack.
  //
  // Which one depends on VERTICAL room, not on the layout: the stacked view needs about 450px of
  // viewport for a route selection and 530px for a vehicle (whose header carries an image, attribute
  // chips and a disruption banner), below which the top list is squeezed under its 120px floor. See
  // STACK_MIN_HEIGHT in useLayoutMode.
  //
  // `fill` stretches it to a pinned panel's height — the tablet side panel. The desktop cards size to
  // their content, so they leave it off.
  const selectionPanel = (bare: boolean, fill = false) =>
    selected.station ? (
      <StationInformation bare={bare} fill={fill} station={selected.station} />
    ) : selected.fleet && !selected.trip ? (
      <FleetInformation bare={bare} fill={fill} fleet={selected.fleet} />
    ) : someSelected ? (
      <Information bare={bare} fill={fill} selected={selected} />
    ) : null;

  // Mobile is ALWAYS tabbed, however tall the phone: the sheet's snap heights are measured against that
  // layout (halfExtra below is built from PANE_FLOOR_MOBILE), so stacking would change what the mid snap
  // means. Only the two panel layouts get to choose, and only on height.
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
        {/* The search itself — one instance for every layout, placed into whichever slot the layout below
          offers. Rendered unconditionally and at a fixed position in this tree, which is what keeps it
          alive across a breakpoint: on mobile the slot is inside the sheet, otherwise it is the floating
          card. */}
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
            // The locate button rides the sheet's top edge — mobile is the only layout with a sheet
            // to ride. The other two float it in the map's bottom-right corner instead; same button,
            // different placement (see FloatingLocateFab below).
            aside={<LocateFab />}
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
          /* Desktop and tablet share this row, and therefore share the <Filters /> below it: same component
           at the same position, so narrowing the window past lg reuses the instance instead of rebuilding
           it. The two differ only in what the row is pinned to and how many panels it holds.

           desktop — pinned at the top, items-start, so each card takes the height its content needs, with
             a second card on the right for the selection.
           tablet  — pinned top AND bottom, items-stretch, so the single panel fills the viewport. There
             is no room for a second: at 840px the two panels plus the search would need 688px of chrome.
             The selection therefore replaces the filters here, as it did in the sheet. */
          <>
            <div
              className={cn(
                "pointer-events-none absolute inset-x-(--panel-gap) top-(--panel-gap) z-10 flex gap-2",
                mode === "desktop"
                  ? "items-start"
                  : "bottom-(--panel-gap) items-stretch",
              )}
            >
              {/* Always reserve the left-panel slot, even before Filters has data, so the search doesn't
              shift left while the panel is missing — mirrors the right-panel slot below. */}
              <div className="w-(--panel-width) shrink-0">
                {/* Tablet shows the selection in place of the filters — the details keep their merged
                (tabbed) form, which is what fits one panel; only the surface around them changes. */}
                {mode === "tablet" && someSelected ? (
                  stacked ? (
                    // Stacked sections bring their own <Panel>; `fill` pins it to the panel's height.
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
                    // Too short to expand a mode inline (ten collapsed headers are 480px), so open it as a
                    // drill page instead — the same treatment mobile always gets.
                    drillIn={!stacked}
                    searchFocused={searchFocused}
                    {...filterNav}
                  />
                )}
              </div>
              {/* The search is not a child of this row — it is the single instance above, clearing these
              panels with its own insets. */}
              <div className="flex-1" />
              {/* Desktop only: the selection gets its own card on the right. Always reserved, even when
              empty, so the search's width and position stay fixed whether or not anything is selected. */}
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
                      // Too short to stack: the tabbed view, which is bare, so the card comes from here.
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
            {/* Bottom-right of the app, out of the panel row: the row is pinned to the TOP on desktop
            and its children size to their content, so the corner isn't a place this row can reach. The
            corner is the selection panel's whenever that panel reaches it — which only desktop's can,
            since tablet shows the selection in its LEFT panel instead. */}
            <FloatingLocateFab panel={mode === "desktop" ? rightPanel : null} />
          </>
        )}
      </SheetContext.Provider>
    </FilterNavContext.Provider>
  );
}
