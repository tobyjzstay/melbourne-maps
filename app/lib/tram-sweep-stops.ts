import {
  TRAM_CITY_CIRCLE_STOPS,
  TRAM_ORIGIN_STOPS,
  TRAM_TERMINUS_STOPS,
} from "@/generated/tram-sweep-stops";
import { TRAM_STOP_MAP } from "./tram-stops";

export { TRAM_CITY_CIRCLE_STOPS, TRAM_ORIGIN_STOPS, TRAM_TERMINUS_STOPS };

export const TRAM_CROSSOVER_STOPS: number[] = [
  1022, 1025, 1029, 1036, 1041, 1052, 1085, 1089, 1102, 1108, 1123, 1129, 1140,
  1165, 1180, 1207, 1216, 1255, 1270, 1294, 1301, 1306, 1313, 1333, 1339, 1346,
  1366, 1373, 1417, 1426, 1434, 1444, 1448, 1521, 1535, 1536, 1541, 1543, 1572,
  1659, 1661, 1663, 1671, 1709, 1716, 1727, 1729, 1732, 1743, 1751, 1771, 1772,
  1782, 1825, 1842, 1855, 1860, 1867, 1883, 1921, 1923, 1950, 1959, 1966, 1970,
  2015, 2022, 2030, 2038, 2042, 2053, 2086, 2091, 2103, 2110, 2124, 2130, 2141,
  2166, 2215, 2224, 2227, 2253, 2256, 2271, 2281, 2283, 2295, 2303, 2308, 2314,
  2322, 2335, 2340, 2348, 2352, 2353, 2367, 2374, 2398, 2420, 2428, 2436, 2444,
  2453, 2522, 2531, 2536, 2537, 2543, 2554, 2561, 2573, 2626, 2652, 2661, 2662,
  2665, 2707, 2710, 2718, 2729, 2731, 2733, 2744, 2753, 2761, 2775, 2783, 2825,
  2843, 2856, 2861, 2868, 2884, 2922, 2925, 2929, 2951, 2960, 2967, 2971, 3001,
  3004, 3010, 3013, 3014, 3020, 3022, 3052, 3055, 3061, 3069, 3074, 3103, 3107,
  3108, 3111, 3113, 3114, 3119, 3120, 3156, 3160, 3170, 3174, 3177, 3201, 3203,
  3207, 3209, 3252, 3257, 3303, 3304, 3309, 3310, 3312, 3351, 3356, 3399, 3403,
  3405, 3408, 3412, 3498, 3501, 3503, 3506, 3512, 3550, 3551, 3555, 3558, 3597,
  3600, 3601, 3603, 3604, 3608, 3613, 3622, 3624, 3653, 3656, 3659, 3660, 3696,
  3699, 3700, 3702, 3703, 3706, 3711, 3724, 3726, 3805, 3809, 3813, 3818, 3829,
  3903, 3907, 4042, 4051, 4057, 4141, 4150, 4156, 4254, 4353,
];

export const TRAM_TARGETED_STOPS: number[] = [
  1031, 1036, 1070, 1083, 1101, 1112, 1137, 1283, 1419, 1441, 1626, 1729, 2725,
  3058, 3173, 3178, 3403, 3510, 3551, 3650, 3651, 3697, 3709, 3726, 3829, 3910,
  3918,
];

export const TRAM_SWEEP_STOPS: number[] = [
  ...TRAM_CITY_CIRCLE_STOPS,
  ...TRAM_CROSSOVER_STOPS,
  ...TRAM_ORIGIN_STOPS,
  ...TRAM_TARGETED_STOPS,
  ...TRAM_TERMINUS_STOPS,
];

export const TRAM_DEPOT_STOPS = new Set<number>([
  1053, 1083, 1166, 1288, 1289, 1427, 1428, 1456, 1555, 1643, 1708, 1729, 1842,
  1939, 2053, 2166, 2286, 2288, 2427, 2456, 2708, 2727, 2842, 2878, 2939, 3356,
]);

// The depot StopNos as GTFS stop_ids. A number the bridge doesn't know is REPORTED rather than dropped:
// silently ignoring it would leave a depot variant classified as a route branch with nothing to say why.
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
