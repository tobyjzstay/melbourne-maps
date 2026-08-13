import React from "react";
import { RailCategory } from "./lib/rail";

// Display toggles from the filter panel: which overlays/markers show, plus the service-network and
// Night Network views. Split out of the map's data context (see MapContext) so toggling one doesn't
// re-render data consumers, and a vehicle poll doesn't re-render toggle-only consumers.
export type MapSettings = {
  // Physical tram track layout overlay.
  showTracks: boolean;
  setShowTracks: React.Dispatch<React.SetStateAction<boolean>>;
  // Which heavy-rail category (if any) is overlaid.
  railNetwork: RailCategory | null;
  setRailNetwork: React.Dispatch<React.SetStateAction<RailCategory | null>>;
  // Master toggle for all live vehicle markers.
  showVehicles: boolean;
  setShowVehicles: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleId: boolean;
  setShowVehicleId: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleLabel: boolean;
  setShowVehicleLabel: React.Dispatch<React.SetStateAction<boolean>>;
  showVehicleType: boolean;
  setShowVehicleType: React.Dispatch<React.SetStateAction<boolean>>;
  // The per-marker "last updated" (age) badge.
  showVehicleUpdated: boolean;
  setShowVehicleUpdated: React.Dispatch<React.SetStateAction<boolean>>;
  // Debug mode (development only): numbered shape vertices + raw ID fields in the info panel.
  debugMode: boolean;
  setDebugMode: React.Dispatch<React.SetStateAction<boolean>>;
  // Combined route-code labels along the polylines.
  showRouteLabels: boolean;
  setShowRouteLabels: React.Dispatch<React.SetStateAction<boolean>>;
  // One-way direction arrows along the route lines (PTV MSG p.175).
  showArrows: boolean;
  setShowArrows: React.Dispatch<React.SetStateAction<boolean>>;
  // Stop-direction ticks on the route lines (PTV MSG p.165), incl. terminus caps.
  showTicks: boolean;
  setShowTicks: React.Dispatch<React.SetStateAction<boolean>>;
  // Modes drawn as a single-colour "service network" overlay rather than per-route.
  networkModes: Set<string>;
  setNetworkModes: React.Dispatch<React.SetStateAction<Set<string>>>;
  // Night Network view: show only night routes, all in the night colour.
  nightMode: boolean;
  setNightMode: React.Dispatch<React.SetStateAction<boolean>>;
};

export const MapSettingsContext = React.createContext<MapSettings>(
  Object.create(null),
);

export function useMapSettings(): MapSettings {
  const [showTracks, setShowTracks] = React.useState(false);
  const [railNetwork, setRailNetwork] = React.useState<RailCategory | null>(
    null,
  );
  const [showVehicles, setShowVehicles] = React.useState(true);
  const [showVehicleId, setShowVehicleId] = React.useState(false);
  const [showVehicleLabel, setShowVehicleLabel] = React.useState(false);
  const [showVehicleType, setShowVehicleType] = React.useState(true);
  const [showVehicleUpdated, setShowVehicleUpdated] = React.useState(true);
  const [debugMode, setDebugMode] = React.useState(false);
  const [showRouteLabels, setShowRouteLabels] = React.useState(true);
  const [showArrows, setShowArrows] = React.useState(true);
  const [showTicks, setShowTicks] = React.useState(true);
  const [networkModes, setNetworkModes] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [nightMode, setNightMode] = React.useState(false);

  // Setters are stable, so only the values drive the memo.
  return React.useMemo(
    () => ({
      showTracks,
      setShowTracks,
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
      showRouteLabels,
      setShowRouteLabels,
      showArrows,
      setShowArrows,
      showTicks,
      setShowTicks,
      networkModes,
      setNetworkModes,
      nightMode,
      setNightMode,
    }),
    [
      showTracks,
      railNetwork,
      showVehicles,
      showVehicleId,
      showVehicleLabel,
      showVehicleType,
      showVehicleUpdated,
      debugMode,
      showRouteLabels,
      showArrows,
      showTicks,
      networkModes,
      nightMode,
    ],
  );
}
