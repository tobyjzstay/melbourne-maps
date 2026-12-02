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

// Feed → its overlay colour for the "service network" view. Keyed by string, not Feed: lookups come
// from runtime feed tags (route.feed, activeFeeds) typed as string.
export const MODE_COLORS = new Map<string, ModeColor>(
  MODES.map((mode) => [mode.feed, mode.color]),
);

/**
 * The one feed to represent a stop by (466 serve several): the first of its modes in MODES order, the
 * map's stacking priority. Not modes[0]: ingest sorts modes lexically, which would recolour 302 stops
 * (Southern Cross reads '102' before '2' and turns interstate black).
 */
export const primaryFeed = (modes: string[] | undefined): Feed | undefined =>
  MODES.find((mode) => modes?.includes(mode.feed))?.feed;
