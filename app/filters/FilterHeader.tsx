import {
  Bug,
  CalendarArrowUp,
  Car,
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
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Summary } from "../components/Summary";
import { MAP } from "../constants";
import { RAIL_CATEGORIES, RailCategory } from "../lib/rail";
import { MapContext, SelectedContext } from "../maps";
import { MapSettingsContext } from "../useMapSettings";

// The filter panel's fixed top bar: app title, per-vehicle-overlay toggles, the
// rail-network selector and "collapse all". Reads its toggles straight from
// MapContext; onCollapseAll is owned by Filters (it also clears the panel's local
// expansion state, not just context).
export function FilterHeader({ onCollapseAll }: { onCollapseAll: () => void }) {
  const {
    railNetwork,
    setRailNetwork,
    showVehicles,
    setShowVehicles,
    showVehicleId,
    setShowVehicleId,
    showVehicleLabel,
    setShowVehicleLabel,
    showVehicleType,
    setShowVehicleType,
    showVehicleUpdated,
    setShowVehicleUpdated,
    debugMode,
    setDebugMode,
    nightMode,
    setNightMode,
    showRouteLabels,
    setShowRouteLabels,
    showArrows,
    setShowArrows,
    showTicks,
    setShowTicks,
  } = React.useContext(MapSettingsContext);
  const { zoom } = React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);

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
        <h1 className="text-lg md:text-base font-semibold">Melbourne Maps</h1>
        {process.env.NODE_ENV === "development" && (
          <IconButton
            onClick={() => setDebugMode((v) => !v)}
            active={debugMode}
            label={`${debugMode ? "Disable" : "Enable"} debug mode`}
          >
            <Icon icon={Bug} />
          </IconButton>
        )}
      </div>
      {/* Toggles + the rail selector share one wrapping row. gap-2 on mobile matches the 8dp spacing the
          32px touch targets want (tightening to gap-1 on md+); flex-wrap lets them fall to a second line on
          a narrow screen instead of overflowing. */}
      <div className="flex flex-wrap items-center gap-2 md:gap-1">
        <IconButton
          onClick={() => setShowVehicles((v) => !v)}
          active={showVehicles}
          label="Vehicles"
        >
          <Icon icon={Car} />
        </IconButton>
        <IconButton
          onClick={() => {
            setShowVehicleLabel(false);
            setShowVehicleId((v) => !v);
          }}
          disabled={!showVehicles}
          active={showVehicleId}
          label="IDs"
        >
          <Icon icon={IdCard} />
        </IconButton>
        <IconButton
          onClick={() => {
            setShowVehicleId(false);
            setShowVehicleLabel((v) => !v);
          }}
          disabled={!showVehicles}
          active={showVehicleLabel}
          label="Classes"
        >
          <Icon icon={Shapes} />
        </IconButton>
        <IconButton
          onClick={() => setShowVehicleType((v) => !v)}
          disabled={!showVehicles}
          active={showVehicleType}
          label="Types"
        >
          <Icon icon={Tag} />
        </IconButton>
        <IconButton
          onClick={() => setShowVehicleUpdated((v) => !v)}
          disabled={!showVehicles}
          active={showVehicleUpdated}
          label="Last Updated"
        >
          <Icon icon={CalendarArrowUp} />
        </IconButton>
        <IconButton
          onClick={() => setShowRouteLabels((v) => !v)}
          disabled={!labelsVisible}
          active={showRouteLabels}
          label={labelsVisible ? "Labels" : "Labels (zoom in to show)"}
        >
          <Icon icon={Signpost} />
        </IconButton>
        <IconButton
          onClick={() => setShowArrows((v) => !v)}
          disabled={!arrowsVisible}
          active={showArrows}
          label={
            arrowsVisible
              ? "Direction arrows"
              : "Direction arrows (zoom in to show)"
          }
        >
          <Icon icon={Milestone} />
        </IconButton>
        <IconButton
          onClick={() => setShowTicks((v) => !v)}
          disabled={!ticksVisible}
          active={showTicks}
          label={ticksVisible ? "Stop ticks" : "Stop ticks (zoom in to show)"}
        >
          <Icon icon={GitCommitHorizontal} />
        </IconButton>
        <IconButton
          onClick={() => setNightMode((v) => !v)}
          active={nightMode}
          label="Night Network"
        >
          <Icon icon={Moon} />
        </IconButton>
        {/* OSM rail selector shares the wrapping toggle row — a 24px glyph (control-sized, footprint 32px
            with m-1) + a ~32px-tall select, reverting to the compact desktop sizing on md+. It flows in
            after the toggles and wraps with them. */}
        <label className="flex items-center gap-2 text-sm md:gap-1 md:text-xs">
          <Icon
            icon={TrainTrack}
            control
            className={`shrink-0 m-1 transition ${railNetwork ? "" : "opacity-50"}`}
          />
          <select
            value={railNetwork ?? ""}
            onChange={(e) =>
              setRailNetwork((e.target.value || null) as RailCategory | null)
            }
            className="rounded bg-white/10 px-2 py-1.5 text-sm outline-none md:px-1.5 md:py-1 md:text-xs"
          >
            <option value="">Off</option>
            {RAIL_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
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
