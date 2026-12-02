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
import { fleetClassOf, getFleetClassesByMode } from "../lib/fleet";
import { MODES } from "../lib/modes";
import { RouteType } from "@/types/gtfs";
import { Divider } from "../components/Divider";
import { MultiSelect } from "../components/MultiSelect";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Summary } from "../components/Summary";
import { HistoryPicker } from "./HistoryPicker";
import { MAP } from "../constants";
import { MapContext, SelectedContext, VehicleContext } from "../map/maps";
import { SheetContext } from "../SheetContext";
import { MapSettingsContext } from "../hooks/useMapSettings";

/** Classes that are variants of one another, gathered under their shared name: A1/A2 under "A",
 *  E1/E1.5/E2 under "E", XT1/XT2 under "XT", 3VL/3VR/3VS under "3V". Clusters by the label minus its
 *  last run of same-kind characters ("3VL"→"3"), then names each cluster by what its members share
 *  ("3V"). A family of one stays a plain row. */
function familiesOf(
  classes: string[],
): (
  | { label: string; options: { label: string; value: string }[] }
  | { label: string; value: string }
)[] {
  const clusters = new Map<string, string[]>();
  for (const name of classes) {
    const runs = name.match(/\d+(?:\.\d+)?|[A-Za-z]+/g) ?? [name];
    const key = runs.length > 1 ? runs.slice(0, -1).join("") : name;
    (clusters.get(key) ?? clusters.set(key, []).get(key)!).push(name);
  }
  const commonPrefix = (names: string[]) => {
    let prefix = names[0];
    for (const name of names.slice(1)) {
      let i = 0;
      while (i < prefix.length && prefix[i] === name[i]) i++;
      prefix = prefix.slice(0, i);
    }
    return prefix;
  };
  return [...clusters.values()].map((names) =>
    names.length > 1
      ? {
          label: commonPrefix(names),
          options: names.map((c) => ({ value: c, label: c })),
        }
      : { value: names[0], label: names[0] },
  );
}

// Grouped by mode (MODES order), then by class family. Computed once: the roster is static.
const FLEET_CLASS_GROUPS = (() => {
  const byMode = getFleetClassesByMode();
  return MODES.flatMap((mode) => {
    const classes = byMode.get(Number(mode.feed) as RouteType);
    return classes?.length
      ? [
          {
            image: mode.image,
            label: mode.label,
            options: familiesOf(classes),
          },
        ]
      : [];
  });
})();

/** How many vehicles of each class are running, by the vehicle search's route resolution. A vehicle
 *  with no resolvable route has no class (the roster is keyed by mode), matching the map, where the
 *  class filter hides it. */
function useClassCounts(): Map<string, number> {
  const vehicleMap = React.useContext(VehicleContext);
  const { routeMap, vehicleMetaMap } = React.useContext(MapContext);
  return React.useMemo(() => {
    const counts = new Map<string, number>();
    if (!routeMap) return counts;
    for (const [key, vehicle] of vehicleMap) {
      // The server's attribution (the vehicle's shape's route) first. The feed's trip.routeId is the
      // route number for buses, so it's only trusted when the route map knows it.
      const routeId =
        vehicleMetaMap.get(key)?.routeId ?? vehicle.trip?.routeId ?? undefined;
      const route = routeId ? routeMap.get(routeId) : undefined;
      const fleetClass = route
        ? fleetClassOf(route.type, vehicle.vehicle?.id ?? "")
        : null;
      if (fleetClass) counts.set(fleetClass, (counts.get(fleetClass) ?? 0) + 1);
    }
    return counts;
  }, [vehicleMap, routeMap, vehicleMetaMap]);
}

// The filter panel's fixed top bar: app title, overlay toggles, the rail-network selector and "collapse
// all". `drillIn` mirrors Filters' prop (modes open as their own page); it gates the Filters button and
// "collapse all" rather than the md: width, since a short tablet or desktop drills too (see
// STACK_MIN_HEIGHT).
export function FilterHeader({
  onCollapseAll,
  drillIn = false,
}: {
  drillIn?: boolean;
  onCollapseAll: () => void;
}) {
  const {
    railTrack,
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
    fleetClasses,
    update,
    toggle,
  } = React.useContext(MapSettingsContext);
  const { zoom } = React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);
  const { remeasure } = React.useContext(SheetContext);
  // Drill-in panels only: the toggle row starts collapsed behind a "Filters" button so the sheet's peek
  // stays minimal (title + search). A panel drills because it is short on room.
  const [showLayers, setShowLayers] = React.useState(false);
  // Ask the sheet to resize with the row's animation so the search below stays anchored (a no-op off
  // mobile).
  const toggleLayers = () => {
    setShowLayers((s) => !s);
    remeasure();
  };

  // Labels and arrows render only from their minzoom, so their toggles are disabled below it.
  const labelsVisible = zoom >= MAP.zoom.label;
  // Rebuilt when the counts change (a poll); the roster never does.
  const classCounts = useClassCounts();
  const classGroups = React.useMemo(
    () =>
      FLEET_CLASS_GROUPS.map((group) => ({
        ...group,
        options: group.options.map((option) =>
          "options" in option
            ? {
                ...option,
                options: option.options.map((child) => ({
                  ...child,
                  count: classCounts.get(child.value) ?? 0,
                })),
              }
            : { ...option, count: classCounts.get(option.value) ?? 0 },
        ),
      })),
    [classCounts],
  );
  // The selected route's white arrow is drawn at any zoom, so the toggle is also live with a route
  // selected.
  const routeSelected = Boolean(selected.trip || selected.vehicle);
  const arrowsVisible = zoom >= MAP.zoom.arrow || routeSelected;
  // Ticks respect MAP.zoom.tick even for a selected route.
  const ticksVisible = zoom >= MAP.zoom.tick;

  return (
    <Summary className="flex-col">
      <div className="flex items-center justify-between min-h-6">
        <h1 className="flex-grow text-lg compact:text-base font-semibold truncate">
          Melbourne Maps
        </h1>
        <div className="flex items-center gap-1">
          {process.env.NODE_ENV === "development" && (
            <IconButton
              active={debugMode}
              label={`${debugMode ? "Disable" : "Enable"} debug mode`}
              onClick={() => toggle("debugMode")}
            >
              <Icon icon={Bug} />
            </IconButton>
          )}
          {/* Only where the panel drills; elsewhere the row is always inline. */}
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
      {/* Where the panel drills, the toggle row collapses behind the Filters button, animating via the
          grid 0fr→1fr trick (eases to the content's height, no hardcoded max). Elsewhere it is pinned
          open. */}
      <div
        className={`grid transition-[grid-template-rows] duration-200 ease-out ${
          !drillIn || showLayers ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        }`}
      >
        <div className="overflow-hidden">
          {/* gap-2 is the 8dp spacing 32px touch targets want; flex-wrap lets them wrap on a narrow
              screen. */}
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
            {/* Which classes the map draws at all; beside the label toggle as the same subject. Empty =
                every class. */}
            <MultiSelect
              className="shrink-0"
              disabled={!showVehicles}
              emptyLabel="All"
              groups={classGroups}
              label="Fleet classes"
              onChange={(fleetClasses) => update({ fleetClasses })}
              value={fleetClasses}
            />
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
          </div>
        </div>
      </div>
      {/* Only where modes expand in place; a drill-in panel has no accordion to collapse. The debug-only
          time-travel picker takes the row's slack. */}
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
