import React from "react";
import { BottomSheet, Snap } from "./BottomSheet";
import { Panel } from "./components/Panel";
import { Filters } from "./filters";
import { Information } from "./information";
import { StationInformation } from "./information/StationInformation";
import { PANE_FLOOR } from "./information/useResizableSecondary";
import { Selected } from "./maps";
import { Navigation } from "./navigation";
import { useLayoutMode } from "./useLayoutMode";

// Chooses the panel layout by screen size:
//   desktop — two floating cards, exactly as before (+ trip navigation)
//   tablet  — one left side panel: Filters until something is selected, then its details view
//   mobile  — a drag-up bottom sheet (peek / half / full) with the same auto-switch model
// Selecting a route/stop/vehicle auto-shows its details; each details view has its own close button
// (in the header, by Focus) that deselects → back to Filters, in every mode.
export function ResponsivePanels({ selected }: { selected: Selected }) {
  const mode = useLayoutMode();
  const someSelected = Object.values(selected).some(Boolean);

  // Mobile sheet position. Opening a selection raises a collapsed (peek) sheet to half so its details
  // show — but it never shrinks or collapses a height the user chose: navigating between selections, or
  // picking a different feature on the map, keeps their current expansion (half stays half, full stays
  // full). Done at render time (not an effect) so it reacts to selection changes without extra passes.
  const [snap, setSnap] = React.useState<Snap>("peek");
  const [prevSelected, setPrevSelected] = React.useState(someSelected);
  if (someSelected !== prevSelected) {
    setPrevSelected(someSelected);
    if (someSelected && snap === "peek") setSnap("half");
  }

  if (mode === "desktop") {
    return (
      <>
        <Filters />
        <Navigation />
        <Information selected={selected} />
        {selected.station && <StationInformation station={selected.station} />}
      </>
    );
  }

  // Merged (tablet + mobile): the details view for the current selection, else the filter list.
  const details = selected.station ? (
    <StationInformation station={selected.station} bare />
  ) : someSelected ? (
    <Information selected={selected} bare />
  ) : null;

  if (mode === "mobile") {
    // Mid snap = the header + this fixed allowance of the section below it, PRE-computed (BottomSheet
    // never measures the async list) so the sheet doesn't resize when content loads. Sized to whole rows:
    //   details — section heading/tab bar (~28) + PANE_FLOOR (5 rows of 24px) + panel padding (~8)
    //   filters — 4 zones (the mode list sits right under the header, so it gets the full allowance)
    const halfExtra = details ? PANE_FLOOR + 36 : 4 * 48;
    return (
      <BottomSheet snap={snap} onSnapChange={setSnap} halfExtra={halfExtra}>
        {details ?? <Filters bare />}
      </BottomSheet>
    );
  }

  // tablet: full-height left side panel.
  return (
    <Panel className="bottom-3 left-3 top-3 flex w-80 flex-col overflow-hidden">
      {details ?? <Filters bare />}
    </Panel>
  );
}
