import { RouteType } from "@/types/gtfs/route";
import { ModeInfo } from "@/types/modes";

// All transport modes, keyed by GTFS route_type string.
// Order determines the display order in the filters panel.
export const MODES: ModeInfo[] = [
  { feed: String(RouteType.Tram),            label: "Trams",          color: "#78BE20", routeCount: 24  },
  { feed: String(RouteType.UrbanRail),        label: "Metro Train",    color: "#0072ce", routeCount: 34  },
  { feed: String(RouteType.Rail),             label: "Regional Train", color: "#8f1a95", routeCount: 13  },
  { feed: String(RouteType.Bus),              label: "Bus",            color: "#ff8200", routeCount: 542 },
  { feed: String(RouteType.RegionalBus),      label: "Regional Bus",   color: "#ff8200", routeCount: 621 },
  { feed: String(RouteType.RegionalCoach),    label: "Regional Coach", color: "#a57fb2", routeCount: 51  },
  { feed: String(RouteType.LongDistanceRail), label: "Interstate",     color: "#707372", routeCount: 1   },
];
