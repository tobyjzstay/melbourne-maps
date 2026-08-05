import {
  Bug,
  CalendarArrowUp,
  Car,
  IdCard,
  ListCollapse,
  Moon,
  Shapes,
  Tag,
  TrainTrack,
} from "lucide-react";
import React from "react";
import { RAIL_CATEGORIES, RailCategory } from "../lib/rail";
import { MapContext } from "../maps";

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
  } = React.useContext(MapContext);

  return (
    <div className="border-b border-white/10 px-4 py-3">
      <div className="flex items-center justify-between">
        <h1 className="text-sm font-semibold">Melbourne Maps</h1>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setShowVehicles((v) => !v)}
            aria-pressed={showVehicles}
            title={`${showVehicles ? "Hide" : "Show"} vehicles`}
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
            aria-pressed={showVehicleId}
            title={`${showVehicleId ? "Hide" : "Show"} IDs`}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleId ? "" : "opacity-50"}`}
          >
            <IdCard className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setShowVehicleId(false);
              setShowVehicleLabel((v) => !v);
            }}
            aria-pressed={showVehicleLabel}
            title={`${showVehicleLabel ? "Hide" : "Show"} classes`}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleLabel ? "" : "opacity-50"}`}
          >
            <Shapes className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowVehicleType((v) => !v)}
            aria-pressed={showVehicleType}
            title={`${showVehicleType ? "Hide" : "Show"} types`}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleType ? "" : "opacity-50"}`}
          >
            <Tag className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowVehicleUpdated((v) => !v)}
            aria-pressed={showVehicleUpdated}
            title={`${showVehicleUpdated ? "Hide" : "Show"} last updated`}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleUpdated ? "" : "opacity-50"}`}
          >
            <CalendarArrowUp className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => setNightMode((v) => !v)}
            aria-pressed={nightMode}
            title={`${nightMode ? "Hide" : "Show"} Night Network`}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${nightMode ? "" : "opacity-50"}`}
          >
            <Moon className="size-4" />
          </button>
          {/* Debug mode is a development-only affordance. */}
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
      </div>
      <div className="flex align-center justify-between gap-2 mt-2">
        <label className="flex items-center gap-2 text-xs">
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
