import { RouteType } from "@/types/gtfs";

type Mode = { color: string; feed: string; image?: string; label: string };

export const MODES: Mode[] = [
  {
    color: "#78be20", // --color-tram
    feed: String(RouteType.Tram),
    image: "tram",
    label: "Trams",
  },
  {
    color: "#0072ce", // --color-metro-train
    feed: String(RouteType.UrbanRail),
    image: "train",
    label: "Metro Train",
  },
  {
    color: "#8f1a95", // --color-regional-train
    feed: String(RouteType.Rail),
    image: "regional-train",
    label: "Regional Train",
  },
  {
    color: "#008746", // SRL brand green
    feed: "srl",
    image: "srl",
    label: "Suburban Rail Loop",
  },
  {
    color: "#f05123", // Melbourne Airport Rail — brand orange
    feed: "mar",
    image: "mar",
    label: "Melbourne Airport Rail",
  },
  {
    color: "#ff8200", // --color-bus
    feed: String(RouteType.Bus),
    image: "bus",
    label: "Bus",
  },
  {
    color: "#ff8200", // --color-bus
    feed: String(RouteType.RegionalBus),
    image: "bus",
    label: "Regional Bus",
  },
  {
    color: "#a57fb2", // --color-regional-coach
    feed: String(RouteType.RegionalCoach),
    image: "coach",
    label: "Regional Coach",
  },
  {
    color: "#ed1c24",
    feed: "skybus",
    image: "skybus",
    label: "SkyBus",
  },
  {
    color: "#000000",
    feed: String(RouteType.LongDistanceRail),
    image: "interstate",
    label: "Interstate",
  },
];
