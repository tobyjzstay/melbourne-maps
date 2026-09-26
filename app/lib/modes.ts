import { Feed } from "@/types/feed";
import { COLORS, ModeColor } from "../constants";

type Mode = {
  color: ModeColor;
  feed: Feed;
  image?: string;
  label: string;
};

export const MODES: Mode[] = [
  {
    color: COLORS.mode.tram,
    feed: Feed.Tram,
    image: "tram",
    label: "Tram",
  },
  {
    color: COLORS.mode.train,
    feed: Feed.Train,
    image: "train",
    label: "Metro Train",
  },
  {
    color: COLORS.mode.regionalTrain,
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
    color: COLORS.mode.replacementBus,
    feed: Feed.ReplacementBus,
    // The bus roundel in the alert orange — the pictograms carry their own fill (they are drawn, not
    // masked), so a mode with its own colour needs its own file. Same glyph as the bus, since it is one.
    image: "replacement-bus",
    label: "Replacement Bus",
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

// Mode (feed) → its single overlay colour, for the "service network" view. Keyed by string (not
// Feed) — lookups come from runtime feed tags (route.feed, route_type strings) whose values are
// feeds but whose static type is string.
export const MODE_COLORS = new Map<string, string>(
  MODES.map((m) => [m.feed, m.color]),
);
