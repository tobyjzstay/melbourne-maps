import { Feed } from "@/types/feed";
import { COLORS } from "../constants";
import { buildFutureRail, FutureRailConfig } from "./future-rail";

// The Suburban Rail Loop, built from OpenStreetMap railway=construction|proposed
// ways named "SRL" — one phase per name (SRL East, North Stage 1/2/2A/2B). The
// stabling facility is a yard, not a running line, so it's excluded.
const SRL_CONFIG: FutureRailConfig = {
  feed: Feed.SRL,
  color: COLORS.mode.srl,
  shortName: "SRL",
  phaseOf: (way) =>
    way.railway &&
    way.railway !== "rail" &&
    way.name &&
    /^SRL/i.test(way.name) &&
    !/stabling/i.test(way.name)
      ? way.name
      : null,
  // Announced SRL East + North alignment, in order. Existing interchanges resolve
  // from GTFS by name; the new stations carry an approximate coord (snapped to the
  // line). GTFS has a "Burwood" station, but it's ~2.5 km from the SRL's Deakin/
  // Burwood precinct — hence the explicit coord.
  stations: [
    { name: "Cheltenham" },
    { name: "Clayton" },
    { name: "Monash", coord: [-37.911, 145.133] },
    { name: "Glen Waverley" },
    { name: "Burwood", coord: [-37.847, 145.115] },
    { name: "Box Hill" },
    { name: "Doncaster", coord: [-37.787, 145.125] },
    { name: "Heidelberg" },
    { name: "Bundoora", coord: [-37.701, 145.067] },
    { name: "Reservoir" },
    { name: "Fawkner" },
    { name: "Broadmeadows" },
    { name: "Melbourne Airport", coord: [-37.669, 144.849] },
  ],
};

export const getSrlData = () => buildFutureRail(SRL_CONFIG);
