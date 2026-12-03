import { TRAM_STOP_MAP } from "./tram-stops";

export const TRAM_DEPOT_STOPS = new Set<number>([
  1053, 1083, 1166, 1288, 1289, 1427, 1428, 1456, 1555, 1643, 1708, 1729, 1842,
  1939, 2053, 2166, 2286, 2288, 2427, 2456, 2708, 2727, 2842, 2878, 2939, 3356,
]);

// A StopNo the bridge doesn't know is reported rather than dropped, or a depot variant would be
// classified as a route branch with nothing to say why.
export function depotStopIds(): Set<string> {
  const out = new Set<string>();
  const missing: number[] = [];
  for (const stopNo of TRAM_DEPOT_STOPS) {
    const stopId = TRAM_STOP_MAP[stopNo];
    if (stopId) out.add(stopId);
    else missing.push(stopNo);
  }
  if (missing.length > 0)
    console.warn(
      `Depot StopNos absent from the TramTracker bridge, so not classified: ${missing.join(", ")}`,
    );
  return out;
}
