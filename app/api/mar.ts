import { Feed } from "@/types/feed";
import { COLORS } from "../constants";
import { buildFutureRail, FutureRailConfig, gtfsMetaIds } from "./future-rail";

// Melbourne Airport Rail (Sunshine–Airport), built from OpenStreetMap
// railway=construction|proposed ways. OSM labels the corridor under three names
// ("Airport Line", "Melbourne Airport Rail Link", "Future Airport Line
// alignment"); all are grouped into one line. Three stations: the Sunshine
// interchange, a new Keilor East station (serving Keilor East / Keilor Park /
// Airport West — exact site TBC, so an approximate coord snapped to the
// alignment) and the new airport station.
const MAR_NAME = /Airport Line|Melbourne Airport Rail/i;

// GTFS-style metro id per phase (see gtfsMetaIds): a unique 3-letter code, keyed by the OSM phase name.
const MAR_CODES: Record<string, string> = {
  "Melbourne Airport Rail": "MAR",
};

const MAR_CONFIG: FutureRailConfig = {
  feed: Feed.MAR,
  color: COLORS.mode.mar,
  shortName: "MAR",
  // OSM digitises the corridor as many short segments with node-id gaps, so the dual-bore stitch
  // stalls mid-corridor (well short of Sunshine). Draw the node-stitched centreline, which spans the
  // full Airport↔Sunshine alignment.
  singleTrack: true,
  phaseOf: (way) =>
    way.railway && way.railway !== "rail" && way.name && MAR_NAME.test(way.name)
      ? "Melbourne Airport Rail"
      : null,
  // Mimic the GTFS metro id scheme (aus:vic:vic-02-<CODE>: etc.); unmapped phases keep the slug default.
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
