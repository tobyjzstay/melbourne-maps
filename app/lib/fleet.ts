import { RouteType } from "@/types/gtfs";

export type Fleet = { label: string; image?: string; accessible?: boolean; airConditioned?: boolean };

export function getFleet(routeType: RouteType | undefined, vehicleId: string): Fleet | null {
  switch (routeType) {
    case RouteType.Tram:
      return getTramFleet(vehicleId);
    case RouteType.UrbanRail:
      return getRailFleet(vehicleId);
    default:
      return null;
  }
}

/**
 * @see {@link https://yarratrams.com.au/our-fleet-today|Yarra Trams}
 * @see {@link https://vicsig.net/index.php?page=trams&section=rollingstock|Vicsig }
 */
function getTramFleet(vehicleId: string): Fleet | null {
  const n = parseInt(vehicleId, 10);
  if (Number.isNaN(n)) return null;

  if (n >= 116 && n <= 230) return { label: "Z3", image: "z3" };
  if (n >= 232 && n <= 258) return { label: "A1", image: "a" };
  if (n >= 259 && n <= 300) return { label: "A2", image: "a" };
  if (n >= 856 && n <= 1020) return { label: "W8", image: "w8" };
  if (n >= 2003 && n <= 2132) return { label: "B2", image: "b2", airConditioned: true };
  if (n >= 3001 && n <= 3036) return { label: "C1", image: "c1", accessible: true, airConditioned: true };
  if ([5103, 5106, 5111, 5113, 5123].includes(n))
    return { label: "C2", image: "c2", accessible: true, airConditioned: true };
  if (n >= 3501 && n <= 3538) return { label: "D1", image: "d1", accessible: true, airConditioned: true };
  if (n >= 5001 && n <= 5021) return { label: "D2", image: "d2", accessible: true, airConditioned: true };
  if ([6018, 6019, 6023, 6029, 6030, 6043, 6059].includes(n))
    return { label: "E1.5", image: "e", accessible: true, airConditioned: true };
  if (n >= 6001 && n <= 6050) return { label: "E1", image: "e", accessible: true, airConditioned: true };
  if (n >= 6051 && n <= 6100) return { label: "E2", image: "e", accessible: true, airConditioned: true };
  if (n >= 7001 && n <= 7100) return { label: "G", accessible: true, airConditioned: true };

  return null;
}

/**
 * @see {@link https://vicsig.net/suburban/fleet|Vicsig }
 */
function getRailFleet(vehicleId: string): Fleet | null {
  const cars = vehicleId.toUpperCase().split("-").filter(Boolean);

  const fleets: Array<{ regex: RegExp; fleet: Fleet }> = [
    {
      regex: /^9[01237-9]\d{2}M$/,
      fleet: { label: "HCMT", accessible: true, airConditioned: true },
    },
    {
      regex: /^8[1-6]05M?$/,
      fleet: { label: "X'Trapolis 2", accessible: true, airConditioned: true },
    },
    {
      regex: /^(?:7\d{2}|8[0-3]\d|84[0-4])M$|^2(?:5[0-6]\d|57[0-2])T$/,
      fleet: { label: "Siemens", accessible: true, airConditioned: true },
    },
    {
      regex:
        /^(?:[1-9]|[1-9]\d|1\d{2}|2(?:[0-7]\d|8[0-8])|8(?:5[1-9]|[6-9]\d)|9(?:[0-7]\d|8[0-6]))M$|^1(?:3(?:0[1-9]|[1-9]\d)|4(?:[0-3]\d|4[0-4])|6(?:2[6-9]|[3-8]\d|9[0-3]))T$/,
      fleet: { label: "X'Trapolis 100", accessible: true, airConditioned: true },
    },
    {
      regex: /^[3-6]\d{2}M$|^1[01]\d{2}T$/,
      fleet: { label: "Comeng", airConditioned: true },
    },
  ];

  for (const car of cars) {
    for (const { regex, fleet } of fleets) {
      if (regex.test(car)) return fleet;
    }
  }

  return null;
}
