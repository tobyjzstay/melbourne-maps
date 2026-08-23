import React from "react";
import {
  loadStoredSettings,
  saveStoredSettings,
  StoredSettings,
} from "./lib/filterPersist";
import { RailCategory } from "./lib/rail";

// The user's display/filter settings from the filter panel — one plain object so it's a single source of
// truth and a clean unit to persist later (see useMapSettings). Split out of the map's data context (see
// MapContext) so toggling one doesn't re-render data consumers, and a vehicle poll doesn't re-render
// toggle-only consumers.
//
// networkModes stays a Set for cheap membership checks at draw time; a future localStorage boundary will
// map it to/from an array (JSON can't serialise a Set). `debugMode` is dev-only and shouldn't be persisted.
export type MapSettings = {
  // Physical tram track overlay (on/off).
  tramTrack: boolean;
  // Which heavy-rail track category (if any) is overlaid.
  railTrack: RailCategory | null;
  // Master toggle for all live vehicle markers.
  showVehicles: boolean;
  showVehicleId: boolean;
  showVehicleLabel: boolean;
  showVehicleType: boolean;
  // The per-marker "last updated" (age) badge.
  showVehicleUpdated: boolean;
  // Debug mode (development only): numbered shape vertices + raw ID fields in the info panel.
  debugMode: boolean;
  // Combined route-code labels along the polylines.
  showRouteLabels: boolean;
  // One-way direction arrows along the route lines (PTV MSG p.175).
  showArrows: boolean;
  // Master toggle for stop markers (circles/labels) + their direction ticks. When off, browse stops
  // and all ticks are hidden; a selected route's stops and a selected stop/station still render.
  showStops: boolean;
  // Stop-direction ticks on the route lines (PTV MSG p.165), incl. terminus caps. Sub-toggle of showStops.
  showTicks: boolean;
  // Modes drawn as a single-colour "service network" overlay rather than per-route.
  networkModes: Set<string>;
  // Night Network view: show only night routes, all in the night colour.
  nightMode: boolean;
  // Filter the route list to only routes active today — i.e. running or upcoming right now, including
  // yesterday's after-midnight tail (see status.ts evalTimetable). Hides routes whose services aren't
  // running at all today. A list filter (doesn't touch per-route map visibility / hiddenIds).
  activeToday: boolean;
};

export const DEFAULT_SETTINGS: MapSettings = {
  tramTrack: false,
  railTrack: null,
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
  activeToday: false,
};

// The keys whose value is a plain boolean — the ones `toggle` accepts (excludes railTrack/networkModes).
type BooleanKeys<T> = {
  [K in keyof T]: T[K] extends boolean ? K : never;
}[keyof T];

// A partial patch, or a function of the current settings (for updates that read the old value — a Set
// toggle, or a mutually-exclusive pair). Merged over the current settings.
export type SettingsPatch =
  | Partial<MapSettings>
  | ((prev: MapSettings) => Partial<MapSettings>);

// The context spreads the settings values (so consumers keep reading `showVehicles` etc. directly) and adds
// the two writers. `update` covers everything; `toggle` is a shorthand for flipping a single boolean.
export type MapSettingsValue = MapSettings & {
  update: (patch: SettingsPatch) => void;
  toggle: (key: BooleanKeys<MapSettings>) => void;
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
    networkModes: new Set(stored?.networkModes),
    debugMode: false,
  };
}

// The inverse: drop the runtime-only `debugMode` and flatten the Set for JSON.
function serialize({ debugMode, networkModes, ...rest }: MapSettings): StoredSettings {
  void debugMode;
  return { ...rest, networkModes: [...networkModes] };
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
