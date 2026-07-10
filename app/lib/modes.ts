import { ModeInfo } from "@/types/modes";

// PTV GTFS folder number for trams — the base feed with the richest pipeline.
export const TRAM_FEED = "3";

// The non-tram GTFS modes, served through the shared routes/shapes/trips/stops
// endpoints via ?feed=<folder>. Folder numbers, labels and colours follow the
// PTV GTFS zip-of-zips (tram is folder "3", handled as the base). routeCount is
// indicative — the filter shows the real count once a mode's routes load.
export const MODES: ModeInfo[] = [
  { feed: "1", label: "Regional Train", color: "#8f1a95", routeCount: 13 },
  { feed: "2", label: "Metro Train", color: "#0072ce", routeCount: 34 },
  { feed: "4", label: "Metro Bus", color: "#ff8200", routeCount: 737 },
  { feed: "5", label: "Regional Coach", color: "#a57fb2", routeCount: 51 },
  { feed: "6", label: "Regional Bus", color: "#ff8200", routeCount: 208 },
  { feed: "10", label: "Interstate", color: "#707372", routeCount: 1 },
  { feed: "11", label: "SkyBus", color: "#e4022d", routeCount: 5 },
];
