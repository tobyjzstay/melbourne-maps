export type TramClass = { class: string; image?: string; accessible?: boolean; airConditioned?: boolean };

/**
 * @see {@link https://yarratrams.com.au/our-fleet-today|Yarra Trams}
 * @see {@link https://vicsig.net/index.php?page=trams&section=rollingstock|Vicsig }
 */
export function getVehicleFleet(vehicleId: string): TramClass | null {
  const n = parseInt(vehicleId, 10);
  if (Number.isNaN(n)) return null;

  if (n >= 116 && n <= 230) return { class: "Z3", image: "z" };
  if (n >= 232 && n <= 300) return { class: "A", image: "a" };
  if (n >= 856 && n <= 1020) return { class: "W8", image: "w" };
  if (n >= 2003 && n <= 2132) return { class: "B", image: "b", airConditioned: true };

  if (n >= 3001 && n <= 3036) return { class: "C1", image: "c1", accessible: true, airConditioned: true };
  if ([5103, 5106, 5111, 5113, 5123].includes(n))
    return { class: "C2", image: "c2", accessible: true, airConditioned: true };

  if (n >= 3501 && n <= 3538) return { class: "D1", image: "d1", accessible: true, airConditioned: true };
  if (n >= 5001 && n <= 5021) return { class: "D2", image: "d2", accessible: true, airConditioned: true };

  if ([6018, 6019, 6023, 6029, 6030, 6043, 6059].includes(n))
    return { class: "E1.5", image: "e", accessible: true, airConditioned: true };
  if (n >= 6001 && n <= 6050) return { class: "E1", image: "e", accessible: true, airConditioned: true };
  if (n >= 6051 && n <= 6100) return { class: "E2", image: "e", accessible: true, airConditioned: true };

  if (n >= 7001 && n <= 7100) return { class: "G", accessible: true, airConditioned: true };

  return null;
}
