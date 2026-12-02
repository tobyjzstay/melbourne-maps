import React from "react";
import {
  loadStoredSettings,
  saveStoredSettings,
  StoredSettings,
} from "../lib/filterPersist";

// The filter panel's display settings, one plain object to persist. Split out of MapContext so a toggle
// doesn't re-render data consumers and a vehicle poll doesn't re-render toggle-only ones. `networkModes` is
// a Set for draw-time membership; storage maps it to an array. `debugMode` isn't persisted.

export type MapSettings = {
  // Development only: numbered shape vertices and raw ID fields in the info panel.
  debugMode: boolean;
  // Fleet classes the map is narrowed to (Z3, HCMT, …); empty means no filter. Once set, a vehicle no
  // roster claims (every bus, any id outside the tables) is hidden too: the filter names what to show.
  fleetClasses: Set<string>;
  // Drawn as a single-colour "service network" rather than per-route.
  networkModes: Set<string>;
  nightMode: boolean;
  railTrack: boolean;
  // PTV MSG p.175.
  showArrows: boolean;
  showRouteLabels: boolean;
  // Hides browse stops and all ticks; a selected route's stops and a selected stop/station still render.
  showStops: boolean;
  // PTV MSG p.165, incl. terminus caps. A sub-toggle of showStops.
  showTicks: boolean;
  showVehicleId: boolean;
  showVehicleLabel: boolean;
  showVehicles: boolean;
  showVehicleType: boolean;
  // The per-marker age badge.
  showVehicleUpdated: boolean;
  tramTrack: boolean;
};

export const DEFAULT_SETTINGS: MapSettings = {
  fleetClasses: new Set(),
  tramTrack: false,
  railTrack: false,
  showVehicles: true,
  showVehicleId: false,
  showVehicleLabel: false,
  showVehicleType: true,
  showVehicleUpdated: true,
  debugMode: false,
  showRouteLabels: true,
  showArrows: false,
  showStops: true,
  showTicks: false,
  networkModes: new Set(),
  nightMode: false,
};

// The keys `toggle` accepts (excludes the Sets).
type BooleanKeys<T> = {
  [K in keyof T]: T[K] extends boolean ? K : never;
}[keyof T];

// A function form for updates that read the old value (a Set toggle, a mutually-exclusive pair).
export type SettingsPatch =
  Partial<MapSettings> | ((prev: MapSettings) => Partial<MapSettings>);

export type MapSettingsValue = MapSettings & {
  toggle: (key: BooleanKeys<MapSettings>) => void;
  update: (patch: SettingsPatch) => void;
};

export const MapSettingsContext = React.createContext<MapSettingsValue>(
  Object.create(null),
);

// Merged over the defaults so a newly-added toggle gets its default rather than `undefined`.
function hydrate(stored: Partial<StoredSettings> | null): MapSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    fleetClasses: new Set(stored?.fleetClasses),
    networkModes: new Set(stored?.networkModes),
    debugMode: false,
  };
}

function serialize({
  debugMode,
  fleetClasses,
  networkModes,
  ...rest
}: MapSettings): StoredSettings {
  // Not persisted: a reload should come back to the normal map.
  void debugMode;
  return {
    ...rest,
    fleetClasses: [...fleetClasses],
    networkModes: [...networkModes],
  };
}

export function useMapSettings(): MapSettingsValue {
  // Client-only (see filterPersist), so reading storage in the lazy initializer can't flash or mismatch
  // hydration.
  const [settings, setSettings] = React.useState<MapSettings>(() =>
    hydrate(loadStoredSettings()),
  );

  // Runs on mount too, harmlessly re-writing the hydrated state.
  React.useEffect(() => {
    saveStoredSettings(serialize(settings));
  }, [settings]);

  const update = React.useCallback((patch: SettingsPatch) => {
    setSettings((prev) => ({
      ...prev,
      ...(typeof patch === "function" ? patch(prev) : patch),
    }));
  }, []);
  const toggle = React.useCallback(
    (key: BooleanKeys<MapSettings>) =>
      setSettings((prev) => ({ ...prev, [key]: !prev[key] })),
    [],
  );

  return React.useMemo(
    () => ({ ...settings, update, toggle }),
    [settings, update, toggle],
  );
}
