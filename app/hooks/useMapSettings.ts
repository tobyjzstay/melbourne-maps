import React from "react";
import {
  loadStoredSettings,
  saveStoredSettings,
  StoredSettings,
} from "../lib/filterPersist";

// The user's display/filter settings from the filter panel — one plain object so it's a single source of
// truth and a clean unit to persist later (see useMapSettings). Split out of the map's data context (see
// MapContext) so toggling one doesn't re-render data consumers, and a vehicle poll doesn't re-render
// toggle-only consumers.
//
// networkModes stays a Set for cheap membership checks at draw time; a future localStorage boundary will
// map it to/from an array (JSON can't serialise a Set). `debugMode` is dev-only and isn't persisted.

export type MapSettings = {
  // Debug mode (development only): numbered shape vertices + raw ID fields in the info panel.
  debugMode: boolean;
  // Fleet classes the map is narrowed to (Z3, HCMT, …). EMPTY means no filter rather than nothing shown
  // — a filter nobody has set should not hide the fleet. Once one IS set, a vehicle whose class no
  // roster claims (every bus, and any id outside the tables) is hidden with the rest: the filter names
  // what to show, not what to rule out.
  fleetClasses: Set<string>;
  // Modes drawn as a single-colour "service network" overlay rather than per-route.
  networkModes: Set<string>;
  // Night Network view: show only night routes, all in the night colour.
  nightMode: boolean;
  // Heavy-rail track overlay (on/off).
  railTrack: boolean;
  // Route variants the CURRENT feed has dropped, from the layered GTFS store: their rows in the filter
  // list (greyed), their lines on the map, and the stops they called at. Off by default — it is a view
  // of what the network USED to be, and showing it unasked would put withdrawn services in front of
  // someone trying to catch a tram.
  showArchive: boolean;
  // One-way direction arrows along the route lines (PTV MSG p.175).
  showArrows: boolean;
  // Combined route-code labels along the polylines.
  showRouteLabels: boolean;
  // Master toggle for stop markers (circles/labels) + their direction ticks. When off, browse stops
  // and all ticks are hidden; a selected route's stops and a selected stop/station still render.
  showStops: boolean;
  // Stop-direction ticks on the route lines (PTV MSG p.165), incl. terminus caps. Sub-toggle of showStops.
  showTicks: boolean;
  showVehicleId: boolean;
  showVehicleLabel: boolean;
  // Master toggle for all live vehicle markers.
  showVehicles: boolean;
  showVehicleType: boolean;
  // The per-marker "last updated" (age) badge.
  showVehicleUpdated: boolean;
  // Physical tram track overlay (on/off).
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
  showArchive: false,
};

// The keys whose value is a plain boolean — the ones `toggle` accepts (excludes the Sets).
type BooleanKeys<T> = {
  [K in keyof T]: T[K] extends boolean ? K : never;
}[keyof T];

// A partial patch, or a function of the current settings (for updates that read the old value — a Set
// toggle, or a mutually-exclusive pair). Merged over the current settings.
export type SettingsPatch =
  Partial<MapSettings> | ((prev: MapSettings) => Partial<MapSettings>);

// The context spreads the settings values (so consumers keep reading `showVehicles` etc. directly) and adds
// the two writers. `update` covers everything; `toggle` is a shorthand for flipping a single boolean.
export type MapSettingsValue = MapSettings & {
  toggle: (key: BooleanKeys<MapSettings>) => void;
  update: (patch: SettingsPatch) => void;
};

export const MapSettingsContext = React.createContext<MapSettingsValue>(
  Object.create(null),
);

// Restore a persisted blob, merged over the defaults so a newly-added toggle gets its default rather than
// `undefined`. `debugMode` is never restored (dev-only), and `networkModes` comes back from its array.
function hydrate(stored: Partial<StoredSettings> | null): MapSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    fleetClasses: new Set(stored?.fleetClasses),
    networkModes: new Set(stored?.networkModes),
    debugMode: false,
  };
}

// The inverse: drop the runtime-only `debugMode` and flatten the Set for JSON.
function serialize({
  debugMode,
  fleetClasses,
  networkModes,
  ...rest
}: MapSettings): StoredSettings {
  // Debug-only and deliberately not persisted — a reload should come back to the normal map.
  void debugMode;
  return {
    ...rest,
    fleetClasses: [...fleetClasses],
    networkModes: [...networkModes],
  };
}

export function useMapSettings(): MapSettingsValue {
  // Client-only (see filterPersist), so reading storage in the lazy initializer is safe — no flash, no
  // hydration mismatch.
  const [settings, setSettings] = React.useState<MapSettings>(() =>
    hydrate(loadStoredSettings()),
  );

  // Persist on change. Runs on mount too, harmlessly re-writing the hydrated state.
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
