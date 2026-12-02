import { Feed } from "@/types/feed";
import { COLORS } from "../constants";
import { buildFutureRail, FutureRailConfig, gtfsMetaIds } from "./future-rail";

// Melbourne Airport Rail (Sunshine–Airport), from OSM railway=construction|proposed ways. OSM names the
// corridor three ways ("Airport Line", "Melbourne Airport Rail Link", "Future Airport Line alignment"),
// all grouped into one line. Keilor East's exact site is TBC, so its coord is approximate, snapped to
// the alignment.
const MAR_NAME = /Airport Line|Melbourne Airport Rail/i;

// A unique 3-letter code per OSM phase name, for gtfsMetaIds.
const MAR_CODES: Record<string, string> = {
  "Melbourne Airport Rail": "MAR",
};

const MAR_CONFIG: FutureRailConfig = {
  feed: Feed.MAR,
  color: COLORS.mode.mar,
  shortName: "MAR",
  // OSM digitises the corridor as many short segments with node-id gaps, so the dual-bore stitch stalls
  // well short of Sunshine. The node-stitched centreline spans the full alignment.
  singleTrack: true,
  phaseOf: (way) =>
    way.railway && way.railway !== "rail" && way.name && MAR_NAME.test(way.name)
      ? "Melbourne Airport Rail"
      : null,
  // Mimics the GTFS metro id scheme (aus:vic:vic-02-<CODE>:); unmapped phases keep the slug default.
  ids: (phase) => {
    const code = MAR_CODES[phase];
    return code ? gtfsMetaIds(code) : undefined;
  },
  stations: [
    { code: "SUN", name: "Sunshine Railway Station" },
    { code: "ALB", name: "Albion Railway Station" },
    {
      code: "KLE",
      name: "Keilor East Railway Station",
      coord: [-37.721, 144.869],
    },
    {
      code: "MAP",
      name: "Melbourne Airport Railway Station",
      coord: [-37.6722, 144.8496],
    },
  ],
};

export const getMarData = () => buildFutureRail(MAR_CONFIG);
