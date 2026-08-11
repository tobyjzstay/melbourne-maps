import { Feed } from "@/types/feed";
import { COLORS } from "../constants";
import { buildFutureRail, FutureRailConfig } from "./future-rail";

// Melbourne Airport Rail (Sunshine–Airport), built from OpenStreetMap
// railway=construction|proposed ways. OSM labels the corridor under three names
// ("Airport Line", "Melbourne Airport Rail Link", "Future Airport Line
// alignment"); all are grouped into one line. Only Sunshine (interchange) and the
// new airport station are stops — the section is otherwise non-stop.
const MAR_NAME = /Airport Line|Melbourne Airport Rail/i;
const MAR_CONFIG: FutureRailConfig = {
  feed: Feed.MAR,
  color: COLORS.mode.mar,
  shortName: "MAR",
  phaseOf: (way) =>
    way.railway && way.railway !== "rail" && way.name && MAR_NAME.test(way.name)
      ? "Melbourne Airport Rail"
      : null,
  stations: [
    { name: "Sunshine" },
    { name: "Melbourne Airport", coord: [-37.669, 144.849] },
  ],
};

export const getMarData = () => buildFutureRail(MAR_CONFIG);
