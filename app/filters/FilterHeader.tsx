import {
  Bug,
  CalendarArrowUp,
  CalendarDays,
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
import { RAIL_CATEGORIES, RailCategory } from "../lib/rail";
import { MapContext, SelectedContext } from "../maps";
import { SheetContext } from "../SheetContext";
import { MapSettingsContext } from "../useMapSettings";

// The filter panel's fixed top bar: app title, per-vehicle-overlay toggles, the
// rail-network selector and "collapse all". Reads its toggles straight from
// MapContext; onCollapseAll is owned by Filters (it also clears the panel's local
// expansion state, not just context).
export function FilterHeader({ onCollapseAll }: { onCollapseAll: () => void }) {
  const {
    railNetwork,
    showVehicles,
    showVehicleId,
    showVehicleLabel,
    showVehicleType,
    showVehicleUpdated,
    debugMode,
    nightMode,
    activeToday,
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
  // Mobile only: the display-toggle row is collapsed behind a "Filters" button so the sheet's peek stays
  // minimal (title + search), Google-Maps style. Always shown inline on md+ (tablet/desktop).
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
        <h1 className="flex-grow text-lg md:text-base font-semibold truncate">
          Melbourne Maps
        </h1>
        <div className="flex items-center gap-1">
          {/* Mobile: reveal/hide the display toggles below. md:hidden — on wider layouts the row is
              always inline, so no toggle is needed. */}
          {process.env.NODE_ENV === "development" && (
            <IconButton
              onClick={() => toggle("debugMode")}
              active={debugMode}
              label={`${debugMode ? "Disable" : "Enable"} debug mode`}
            >
              <Icon icon={Bug} />
            </IconButton>
          )}
          <IconButton
            onClick={toggleLayers}
            active={showLayers}
            label={showLayers ? "Hide filters" : "Filters"}
            className="md:hidden"
          >
            <Icon icon={Funnel} />
          </IconButton>
        </div>
      </div>
      {/* Toggles + the rail selector share one wrapping row. On mobile it's collapsed behind the Filters
          button (keeping the peek minimal), animating open via the grid 0fr→1fr height trick (no hardcoded
          max — it eases to the content's own height). md:grid-rows-[1fr] keeps it always open on wider
          layouts. The inner overflow-hidden clips the row while it's collapsing. */}
      <div
        className={`grid transition-[grid-template-rows] duration-200 ease-out md:grid-rows-[1fr] ${
          showLayers ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        <div className="overflow-hidden">
          {/* gap-2 on mobile matches the 8dp spacing the 32px touch targets want (tightening to gap-1 on
              md+); flex-wrap lets them fall to a second line on a narrow screen instead of overflowing.
              pt-1 gives the row breathing room from the title when open (inside the clipped area, so it
              collapses to nothing too). */}
          <div className="flex flex-wrap items-center gap-2 md:gap-1 md:pt-0">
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
              onClick={() => toggle("activeToday")}
              active={activeToday}
              label="Active today"
            >
              <Icon icon={CalendarDays} />
            </IconButton>
            {/* OSM rail selector shares the wrapping toggle row — a 24px glyph (control-sized, footprint 32px
            with m-1) + a ~32px-tall select, reverting to the compact desktop sizing on md+. It flows in
            after the toggles and wraps with them. */}
            <label className="flex text-sm md:text-xs">
              {/* Icon rides inside the select field (as an adornment) so the options popup spans the whole
                  field width. It dims when no network is selected. */}
              <Select
                value={railNetwork ?? ""}
                onChange={(v) =>
                  update({ railNetwork: (v || null) as RailCategory | null })
                }
                options={[
                  { value: "", label: "Off" },
                  ...RAIL_CATEGORIES.map((c) => ({
                    value: c.value,
                    label: c.label,
                  })),
                ]}
                aria-label="Rail network"
                icon={TrainTrack}
                iconClassName={`transition ${railNetwork ? "opacity-60" : "opacity-30"}`}
                className="md:min-h-6"
              />
            </label>
          </div>
        </div>
      </div>
      {/* Collapse all: hidden on mobile (you browse modes via drill-in pages there, so there's no inline
          accordion to collapse); shown right-aligned on md+. */}
      <div className="hidden justify-end md:flex">
        <IconButton onClick={onCollapseAll} label="Collapse all">
          <Icon icon={ListCollapse} />
        </IconButton>
      </div>
    </Summary>
  );
}
