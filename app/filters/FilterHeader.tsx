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
import { MAP } from "../constants";
import { RAIL_CATEGORIES, RailCategory } from "../lib/rail";
import { MapContext, SelectedContext } from "../maps";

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
    zoom,
  } = React.useContext(MapContext);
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
    <div className="flex flex-col border-b border-white/10 px-4 py-3 gap-2">
      <div className="flex items-center justify-between min-h-6">
        <h1 className="text-sm font-semibold">Melbourne Maps</h1>
        {process.env.NODE_ENV === "development" && (
          <button
            type="button"
            onClick={() => setDebugMode((v) => !v)}
            aria-pressed={debugMode}
            title={`${debugMode ? "Disable" : "Enable"} debug mode`}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${debugMode ? "" : "opacity-50"}`}
          >
            <Bug className="size-4" />
          </button>
        )}
      </div>
      <div className="flex gap-1">
        <button
          type="button"
          onClick={() => setShowVehicles((v) => !v)}
          aria-pressed={showVehicles}
          title="Vehicles"
          className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicles ? "" : "opacity-50"}`}
        >
          <Car className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            setShowVehicleLabel(false);
            setShowVehicleId((v) => !v);
          }}
          disabled={!showVehicles}
          aria-pressed={showVehicleId}
          title="IDs"
          className={`shrink-0 rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${showVehicleId ? "" : "opacity-50"}`}
        >
          <IdCard className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            setShowVehicleId(false);
            setShowVehicleLabel((v) => !v);
          }}
          disabled={!showVehicles}
          aria-pressed={showVehicleLabel}
          title="Classes"
          className={`shrink-0 rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${showVehicleLabel ? "" : "opacity-50"}`}
        >
          <Shapes className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowVehicleType((v) => !v)}
          disabled={!showVehicles}
          aria-pressed={showVehicleType}
          title="Types"
          className={`shrink-0 rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${showVehicleType ? "" : "opacity-50"}`}
        >
          <Tag className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowVehicleUpdated((v) => !v)}
          disabled={!showVehicles}
          aria-pressed={showVehicleUpdated}
          title="Last Updated"
          className={`shrink-0 rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${showVehicleUpdated ? "" : "opacity-50"}`}
        >
          <CalendarArrowUp className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowRouteLabels((v) => !v)}
          disabled={!labelsVisible}
          aria-pressed={showRouteLabels}
          title={labelsVisible ? "Labels" : "Labels (zoom in to show)"}
          className={`shrink-0 rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${showRouteLabels ? "" : "opacity-50"}`}
        >
          <Signpost className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowArrows((v) => !v)}
          disabled={!arrowsVisible}
          aria-pressed={showArrows}
          title={arrowsVisible ? "Direction arrows" : "Direction arrows (zoom in to show)"}
          className={`shrink-0 rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${showArrows ? "" : "opacity-50"}`}
        >
          <Milestone className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowTicks((v) => !v)}
          disabled={!ticksVisible}
          aria-pressed={showTicks}
          title={ticksVisible ? "Stop ticks" : "Stop ticks (zoom in to show)"}
          className={`shrink-0 rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${showTicks ? "" : "opacity-50"}`}
        >
          <GitCommitHorizontal className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setNightMode((v) => !v)}
          aria-pressed={nightMode}
          title="Night Network"
          className={`shrink-0 rounded p-1 transition hover:bg-hover ${nightMode ? "" : "opacity-50"}`}
        >
          <Moon className="size-4" />
        </button>
      </div>
      <div className="flex align-center justify-between gap-1">
        <label className="flex items-center gap-1 text-xs">
          <TrainTrack className={`shrink-0 rounded p-1 transition ${railNetwork ? "" : "opacity-50"}`} />
          <select
            value={railNetwork ?? ""}
            onChange={(e) => setRailNetwork((e.target.value || null) as RailCategory | null)}
            className="rounded bg-white/10 px-1.5 py-1 text-xs outline-none"
          >
            <option value="">Off</option>
            {RAIL_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={onCollapseAll}
          title="Collapse all"
          className={`shrink-0 rounded p-1 transition hover:bg-hover`}
        >
          <ListCollapse className="size-4" />
        </button>
      </div>
    </div>
  );
}
