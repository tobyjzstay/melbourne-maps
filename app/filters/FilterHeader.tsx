import {
  Archive,
  Bug,
  CalendarArrowUp,
  Car,
  CircleSmall,
  Funnel,
  GitCommitHorizontal,
  IdCard,
  ListCollapse,
  Milestone,
  Moon,
  Shapes,
  Signpost,
  Tag,
  TrainTrack,
} from "lucide-react";
import React from "react";
import { Divider } from "../components/Divider";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Summary } from "../components/Summary";
import { HistoryPicker } from "./HistoryPicker";
import { MAP } from "../constants";
import { MapContext, SelectedContext } from "../map/maps";
import { SheetContext } from "../SheetContext";
import { MapSettingsContext } from "../hooks/useMapSettings";

// The filter panel's fixed top bar: app title, per-vehicle-overlay toggles, the
// rail-network selector and "collapse all". Reads its toggles straight from
// MapContext; onCollapseAll is owned by Filters (it also clears the panel's local
// expansion state, not just context).
//
// `drillIn` mirrors the prop of the same name on Filters: the panel opens a mode as its own page instead
// of expanding it in place. Both of the controls it gates used to key off the md: WIDTH, which was the
// same thing back when only mobile drilled. It no longer is — a short tablet or desktop drills too (see
// STACK_MIN_HEIGHT) — and there the width test got both of them backwards: a "collapse all" for an
// accordion that cannot expand, and no way to fold away the toggle row on the panel with the least
// vertical room to spare.
export function FilterHeader({
  onCollapseAll,
  drillIn = false,
}: {
  drillIn?: boolean;
  onCollapseAll: () => void;
}) {
  const {
    railTrack,
    showArchive,
    showVehicles,
    showVehicleId,
    showVehicleLabel,
    showVehicleType,
    showVehicleUpdated,
    debugMode,
    nightMode,
    showRouteLabels,
    showArrows,
    showStops,
    showTicks,
    update,
    toggle,
  } = React.useContext(MapSettingsContext);
  const { zoom } = React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);
  const { remeasure } = React.useContext(SheetContext);
  // Drill-in panels only: the display-toggle row is collapsed behind a "Filters" button so the sheet's
  // peek stays minimal (title + search), Google-Maps style. Shown inline everywhere else.
  //
  // Starts collapsed, which is the point — a panel drills because it is short on room, so the row it can
  // do without goes away until asked for. A panel with room never sees the button and never collapses.
  const [showLayers, setShowLayers] = React.useState(false);
  // Toggling it animates the row open/closed; ask the sheet to grow/shrink in sync so the search below it
  // stays anchored (a no-op off mobile).
  const toggleLayers = () => {
    setShowLayers((s) => !s);
    remeasure();
  };

  // Labels and arrows only render from their minzoom in — disable their toggles below it (like the
  // vehicle sub-toggles are disabled when vehicles are off), since flipping them has no visible effect.
  const labelsVisible = zoom >= MAP.zoom.label;
  // The coloured arrows on every route appear from MAP.zoom.arrow, but the white arrow on the
  // selected route is drawn at any zoom — so the toggle is also live whenever a route is selected.
  const routeSelected = Boolean(selected.trip || selected.vehicle);
  const arrowsVisible = zoom >= MAP.zoom.arrow || routeSelected;
  // Stop-direction ticks always respect the MAP.zoom.tick cap (even for a selected route), so the
  // toggle is disabled below it regardless of selection.
  const ticksVisible = zoom >= MAP.zoom.tick;

  return (
    <Summary className="flex-col">
      <div className="flex items-center justify-between min-h-6">
        <h1 className="flex-grow text-lg compact:text-base font-semibold truncate">
          Melbourne Maps
        </h1>
        <div className="flex items-center gap-1">
          {/* Reveal/hide the display toggles below. Only where the panel drills — elsewhere the row is
              always inline, so there is nothing to toggle. */}
          {process.env.NODE_ENV === "development" && (
            <IconButton
              active={debugMode}
              label={`${debugMode ? "Disable" : "Enable"} debug mode`}
              onClick={() => toggle("debugMode")}
            >
              <Icon icon={Bug} />
            </IconButton>
          )}
          {drillIn && (
            <IconButton
              active={showLayers}
              label={showLayers ? "Hide filters" : "Filters"}
              onClick={toggleLayers}
            >
              <Icon icon={Funnel} />
            </IconButton>
          )}
        </div>
      </div>
      {/* Toggles + the rail selector share one wrapping row. Where the panel drills it's collapsed behind
          the Filters button (keeping the peek minimal), animating open via the grid 0fr→1fr height trick
          (no hardcoded max — it eases to the content's own height). Everywhere else it is pinned open.
          The inner overflow-hidden clips the row while it's collapsing. */}
      <div
        className={`grid transition-[grid-template-rows] duration-200 ease-out ${
          !drillIn || showLayers ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        <div className="overflow-hidden">
          {/* gap-2 matches the 8dp spacing the 32px touch targets want (tightening to gap-1 once the
              targets shrink); flex-wrap lets them fall to a second line on a narrow screen instead of
              overflowing. */}
          <div className="flex flex-wrap items-center gap-2 compact:gap-1">
            <IconButton
              active={showVehicles}
              label="Vehicles"
              onClick={() => toggle("showVehicles")}
            >
              <Icon icon={Car} />
            </IconButton>
            <IconButton
              active={showVehicleId}
              disabled={!showVehicles}
              label="IDs"
              onClick={() =>
                update((s) => ({
                  showVehicleLabel: false,
                  showVehicleId: !s.showVehicleId,
                }))
              }
            >
              <Icon icon={IdCard} />
            </IconButton>
            <IconButton
              active={showVehicleLabel}
              disabled={!showVehicles}
              label="Classes"
              onClick={() =>
                update((s) => ({
                  showVehicleId: false,
                  showVehicleLabel: !s.showVehicleLabel,
                }))
              }
            >
              <Icon icon={Shapes} />
            </IconButton>
            <IconButton
              active={showVehicleType}
              disabled={!showVehicles}
              label="Types"
              onClick={() => toggle("showVehicleType")}
            >
              <Icon icon={Tag} />
            </IconButton>
            <IconButton
              active={showVehicleUpdated}
              disabled={!showVehicles}
              label="Last Updated"
              onClick={() => toggle("showVehicleUpdated")}
            >
              <Icon icon={CalendarArrowUp} />
            </IconButton>
            <Divider orientation="vertical" />
            <IconButton
              active={showStops}
              label="Stops"
              onClick={() => toggle("showStops")}
            >
              <Icon icon={CircleSmall} />
            </IconButton>
            <IconButton
              active={showTicks}
              disabled={!ticksVisible || (!showStops && !routeSelected)}
              label="Ticks"
              onClick={() => toggle("showTicks")}
            >
              <Icon icon={GitCommitHorizontal} />
            </IconButton>
            <Divider orientation="vertical" />
            <IconButton
              active={showRouteLabels}
              disabled={!labelsVisible}
              label="Labels"
              onClick={() => toggle("showRouteLabels")}
            >
              <Icon icon={Signpost} />
            </IconButton>
            <IconButton
              active={showArrows}
              disabled={!arrowsVisible}
              label="Arrows"
              onClick={() => toggle("showArrows")}
            >
              <Icon icon={Milestone} />
            </IconButton>
            <IconButton
              active={nightMode}
              label="Night Network"
              onClick={() => toggle("nightMode")}
            >
              <Icon icon={Moon} />
            </IconButton>
            <IconButton
              active={railTrack}
              label="Rail network"
              onClick={() => toggle("railTrack")}
            >
              <Icon icon={TrainTrack} />
            </IconButton>
            <Divider orientation="vertical" />
            {/* Variants the current feed has dropped — greyed in the list, drawn on the map, with the
                stops they called at. Off by default: it answers "what did this used to be?", which is
                not the question someone opening the map is usually asking. */}
            <IconButton
              active={showArchive}
              label="Archived variants"
              onClick={() => toggle("showArchive")}
            >
              <Icon icon={Archive} />
            </IconButton>
          </div>
        </div>
      </div>
      {/* Collapse all: only where modes expand IN PLACE. A drill-in panel navigates to a mode page
          instead, so there is no inline accordion for this to act on. The time-travel picker shares the
          row, taking the slack the right-aligned button leaves — it needs the width, and it is behind
          the same bug toggle as everything else diagnostic. */}
      {!drillIn && (
        <div className="flex items-center justify-end gap-2 compact:gap-1">
          {process.env.NODE_ENV === "development" && debugMode && (
            <HistoryPicker />
          )}
          <IconButton label="Collapse all" onClick={onCollapseAll}>
            <Icon icon={ListCollapse} />
          </IconButton>
        </div>
      )}
    </Summary>
  );
}
