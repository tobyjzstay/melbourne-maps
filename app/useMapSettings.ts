import React from "react";
import {
  loadStoredSettings,
  saveStoredSettings,
  StoredSettings,
} from "./lib/filterPersist";

// The user's display/filter settings from the filter panel — one plain object so it's a single source of
// truth and a clean unit to persist later (see useMapSettings). Split out of the map's data context (see
// MapContext) so toggling one doesn't re-render data consumers, and a vehicle poll doesn't re-render
// toggle-only consumers.
//
// networkModes stays a Set for cheap membership checks at draw time; a future localStorage boundary will
// map it to/from an array (JSON can't serialise a Set). `debugMode` and `vehicleSource` are dev-only and
// shouldn't be persisted.
/** See MapSettings.vehicleSource. */
export type VehicleSource = "both" | "gtfsr" | "tramtracker";

export type MapSettings = {
  // Physical tram track overlay (on/off).
  tramTrack: boolean;
  // Heavy-rail track overlay (on/off).
  railTrack: boolean;
  // Master toggle for all live vehicle markers.
  showVehicles: boolean;
  showVehicleId: boolean;
  showVehicleLabel: boolean;
  showVehicleType: boolean;
  // The per-marker "last updated" (age) badge.
  showVehicleUpdated: boolean;
  // Debug mode (development only): numbered shape vertices + raw ID fields in the info panel.
  debugMode: boolean;
  // Which source supplies TRAM markers (debug only; other modes are unaffected). Trams come from two
  // places — the GTFS-R vehicle feed, which covers a fraction of the fleet, and the TramTracker stop-board
  // sweep, which covers nearly all of it but positions each tram at its next stop. "both" is what the map
  // normally does: GTFS-R wins per vehicle, the sweep fills the gaps. The single-source modes exist to see
  // one without the other — how much the feed is missing, and how far the sweep's positions sit from real
  // GPS. Runtime-only, like debugMode.
  vehicleSource: VehicleSource;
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
};

export const DEFAULT_SETTINGS: MapSettings = {
  tramTrack: false,
  railTrack: false,
  showVehicles: true,
  showVehicleId: false,
  showVehicleLabel: false,
  showVehicleType: true,
  showVehicleUpdated: true,
  debugMode: false,
  vehicleSource: "both",
  showRouteLabels: true,
  showArrows: false,
  showStops: true,
  showTicks: false,
  networkModes: new Set(),
  nightMode: false,
};

// The keys whose value is a plain boolean — the ones `toggle` accepts (excludes networkModes, a Set).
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
function serialize({
  debugMode,
  vehicleSource,
  networkModes,
  ...rest
}: MapSettings): StoredSettings {
  // Both debug-only and deliberately not persisted — a reload should come back to the normal map.
  void debugMode;
  void vehicleSource;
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
