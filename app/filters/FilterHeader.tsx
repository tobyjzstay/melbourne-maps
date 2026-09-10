import {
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
import { Select } from "../components/Select";
import { Summary } from "../components/Summary";
import { MAP } from "../constants";
import { MapContext, SelectedContext } from "../maps";
import { SheetContext } from "../SheetContext";
import { MapSettingsContext, VehicleSource } from "../useMapSettings";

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
  onCollapseAll: () => void;
  drillIn?: boolean;
}) {
  const {
    railTrack,
    showVehicles,
    showVehicleId,
    showVehicleLabel,
    showVehicleType,
    showVehicleUpdated,
    debugMode,
    vehicleSource,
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
              onClick={() => toggle("debugMode")}
              active={debugMode}
              label={`${debugMode ? "Disable" : "Enable"} debug mode`}
            >
              <Icon icon={Bug} />
            </IconButton>
          )}
          {drillIn && (
            <IconButton
              onClick={toggleLayers}
              active={showLayers}
              label={showLayers ? "Hide filters" : "Filters"}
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
              onClick={() => toggle("showVehicles")}
              active={showVehicles}
              label="Vehicles"
            >
              <Icon icon={Car} />
            </IconButton>
            <IconButton
              onClick={() =>
                update((s) => ({
                  showVehicleLabel: false,
                  showVehicleId: !s.showVehicleId,
                }))
              }
              disabled={!showVehicles}
              active={showVehicleId}
              label="IDs"
            >
              <Icon icon={IdCard} />
            </IconButton>
            <IconButton
              onClick={() =>
                update((s) => ({
                  showVehicleId: false,
                  showVehicleLabel: !s.showVehicleLabel,
                }))
              }
              disabled={!showVehicles}
              active={showVehicleLabel}
              label="Classes"
            >
              <Icon icon={Shapes} />
            </IconButton>
            <IconButton
              onClick={() => toggle("showVehicleType")}
              disabled={!showVehicles}
              active={showVehicleType}
              label="Types"
            >
              <Icon icon={Tag} />
            </IconButton>
            <IconButton
              onClick={() => toggle("showVehicleUpdated")}
              disabled={!showVehicles}
              active={showVehicleUpdated}
              label="Last Updated"
            >
              <Icon icon={CalendarArrowUp} />
            </IconButton>
            <Divider orientation="vertical" />
            <IconButton
              onClick={() => toggle("showStops")}
              active={showStops}
              label="Stops"
            >
              <Icon icon={CircleSmall} />
            </IconButton>
            <IconButton
              onClick={() => toggle("showTicks")}
              disabled={!ticksVisible || (!showStops && !routeSelected)}
              active={showTicks}
              label="Ticks"
            >
              <Icon icon={GitCommitHorizontal} />
            </IconButton>
            <Divider orientation="vertical" />
            <IconButton
              onClick={() => toggle("showRouteLabels")}
              disabled={!labelsVisible}
              active={showRouteLabels}
              label="Labels"
            >
              <Icon icon={Signpost} />
            </IconButton>
            <IconButton
              onClick={() => toggle("showArrows")}
              disabled={!arrowsVisible}
              active={showArrows}
              label="Arrows"
            >
              <Icon icon={Milestone} />
            </IconButton>
            <IconButton
              onClick={() => toggle("nightMode")}
              active={nightMode}
              label="Night Network"
            >
              <Icon icon={Moon} />
            </IconButton>
            <IconButton
              onClick={() => toggle("railTrack")}
              active={railTrack}
              label="Rail network"
            >
              <Icon icon={TrainTrack} />
            </IconButton>
            {/* Debug only: which source supplies tram markers. Sits behind the bug toggle because it's a
                diagnostic — the normal map always combines both. See MapSettings.vehicleSource. */}
            {process.env.NODE_ENV === "development" && debugMode && (
              <>
                <Divider orientation="vertical" />
                <Select
                  value={vehicleSource}
                  onChange={(value) =>
                    update({ vehicleSource: value as VehicleSource })
                  }
                  options={[
                    { value: "both", label: "Both" },
                    { value: "gtfsr", label: "GTFS-R" },
                    { value: "tramtracker", label: "TramTracker" },
                  ]}
                  icon={Car}
                  aria-label="Tram position source"
                />
              </>
            )}
          </div>
        </div>
      </div>
      {/* Collapse all: only where modes expand IN PLACE. A drill-in panel navigates to a mode page
          instead, so there is no inline accordion for this to act on. */}
      {!drillIn && (
        <div className="flex justify-end">
          <IconButton onClick={onCollapseAll} label="Collapse all">
            <Icon icon={ListCollapse} />
          </IconButton>
        </div>
      )}
    </Summary>
  );
}
