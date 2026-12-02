import { Feed } from "@/types/feed";
import { COLORS } from "../constants";
import { buildFutureRail, FutureRailConfig, gtfsMetaIds } from "./future-rail";

// Per OSM phase (keyed by the exact way `name` phaseOf returns, incl. the parenthesised stage):
//   code  — the line mnemonic → route_id (shared, so all phases of a code are one route)
//   sub   — the sub-pattern → a distinct shape/trip id (each stage a separate variant)
//   label — the stage variant's headsign ("Stage 1"); the full-corridor variant uses termini.
// There's no standalone Stage 2: its trunk is shared into both airport options 2A and 2B (see phaseOf).
// sub 1 is the route's main pattern (matching the live feed, whose main pattern is always `.1.`), so SRL
// North's stage variants start at sub 2.
const SRL_PHASES: Record<
  string,
  { code: string; label?: string; name: string; sub: number }
> = {
  "SRL East": { code: "SRE", sub: 1, name: "SRL East" },
  "SRL North (Stage 1)": { code: "SRN", sub: 2, name: "SRL North", label: "Stage 1" }, // prettier-ignore
  "SRL North (Stage 2A)": { code: "SRN", sub: 3, name: "SRL North", label: "Stage 2A" }, // prettier-ignore
  "SRL North (Stage 2B)": { code: "SRN", sub: 4, name: "SRL North", label: "Stage 2B" }, // prettier-ignore
};

// The stabling facility is a yard, not a running line, so it's excluded.
const SRL_CONFIG: FutureRailConfig = {
  feed: Feed.SRL,
  color: COLORS.mode.srl,
  shortName: "SRL",
  phaseOf: (way) => {
    if (
      !way.railway ||
      way.railway === "rail" ||
      !way.name ||
      !/^SRL/i.test(way.name) ||
      /stabling/i.test(way.name)
    )
      return null;
    if (way.name === "SRL North (Stage 2)")
      return ["SRL North (Stage 2A)", "SRL North (Stage 2B)"];
    return way.name;
  },
  // SRL North's stages fan out from Box Hill; Outbound heads back toward it.
  outboundStation: "Box Hill Railway Station",
  // Mimics the GTFS metro id scheme (aus:vic:vic-02-<CODE>:); unmapped phases keep the slug default.
  // Full-corridor variants are sub 1 / sub 5 (see fullCorridors); stages carry sub 2–4.
  ids: (phase) => {
    const p = SRL_PHASES[phase];
    if (!p) return undefined;
    return {
      ...gtfsMetaIds(p.code, p.sub),
      routeName: p.name,
      label: p.label,
    };
  },
  // 2A and 2B share the Box Hill↔Melbourne Airport termini but take different alignments, so each full
  // corridor joins Stage 1 with one branch and gets a "via 2A"/"via 2B" headsign suffix (else they'd
  // merge: same termini + stops). Via 2A is the main pattern (sub 1).
  fullCorridors: (routeName) =>
    routeName === "SRL North"
      ? [
          {
            ...gtfsMetaIds("SRN", 1),
            phases: ["SRL North (Stage 1)", "SRL North (Stage 2A)"],
            suffix: "via 2A",
          },
          {
            ...gtfsMetaIds("SRN", 5),
            phases: ["SRL North (Stage 1)", "SRL North (Stage 2B)"],
            suffix: "via 2B",
          },
        ]
      : undefined,
  // Announced alignment, in order. The six SRL East stations carry coords for the new underground box
  // (official precinct maps), which is offset from the existing platform ("Cheltenham" is at Southland,
  // ~1 km north), so resolving them by GTFS name would misplace them. The rest (early-stage, no released
  // box) resolve from GTFS by name.
  stations: [
    {
      code: "CTM",
      name: "Cheltenham Railway Station",
      coord: [-37.9563, 145.049],
    },
    {
      code: "CLA",
      name: "Clayton Railway Station",
      coord: [-37.9233, 145.1197],
    },
    { code: "MON", name: "Monash Railway Station", coord: [-37.9055, 145.138] },
    {
      code: "GWY",
      name: "Glen Waverley Railway Station",
      coord: [-37.8803, 145.1621],
    },
    {
      code: "BWD",
      name: "Burwood Railway Station",
      coord: [-37.8508, 145.1116],
    },
    {
      code: "BOX",
      name: "Box Hill Railway Station",
      coord: [-37.8186, 145.1226],
    },
    { code: "DON", name: "Doncaster Railway Station" },
    { code: "HDB", name: "Heidelberg Railway Station" },
    { code: "BUN", name: "Bundoora Railway Station" },
    { code: "RES", name: "Reservoir Railway Station" },
    { code: "FAK", name: "Fawkner Railway Station" },
    { code: "BMS", name: "Broadmeadows Railway Station" },
    {
      code: "MAP",
      name: "Melbourne Airport Railway Station",
      coord: [-37.6722, 144.8496],
    },
  ],
};

export const getSrlData = () => buildFutureRail(SRL_CONFIG);
