import { Feed } from "@/types/feed";
import { COLORS, LineColor, ModeColor } from "../constants";

type Mode = {
  color: ModeColor;
  // Single colour for the "service network" overlay, when it differs from `color`
  // (e.g. regional train uses its darker "line" colour). Defaults to `color`.
  networkColor?: ModeColor | LineColor;
  feed: Feed;
  image?: string;
  label: string;
};

export const MODES: Mode[] = [
  {
    color: COLORS.mode.tram,
    feed: Feed.Tram,
    image: "tram",
    label: "Trams",
  },
  {
    color: COLORS.mode.train,
    feed: Feed.Train,
    image: "train",
    label: "Metro Train",
  },
  {
    color: COLORS.mode.regionalTrain,
    networkColor: COLORS.line.regionalTrain,
    feed: Feed.RegionalTrain,
    image: "regional-train",
    label: "Regional Train",
  },

  {
    color: COLORS.mode.bus,
    feed: Feed.Bus,
    image: "bus",
    label: "Bus",
  },
  {
    color: COLORS.mode.regionalBus,
    feed: Feed.RegionalBus,
    image: "bus",
    label: "Regional Bus",
  },
  {
    color: COLORS.mode.coach,
    feed: Feed.Coach,
    image: "coach",
    label: "Regional Coach",
  },
  {
    color: COLORS.mode.skybus,
    feed: Feed.SkyBus,
    image: "skybus",
    label: "SkyBus",
  },
  {
    color: COLORS.mode.interstate,
    feed: Feed.Interstate,
    image: "interstate",
    label: "Interstate",
  },
  {
    color: COLORS.mode.srl,
    feed: Feed.SRL,
    image: "srl",
    label: "Suburban Rail Loop",
  },
  {
    color: COLORS.mode.mar,
    feed: Feed.MAR,
    image: "mar",
    label: "Melbourne Airport Rail",
  },
];
