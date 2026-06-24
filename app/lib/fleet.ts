export type TramClass = { label: string; image: string; accessible?: boolean; airConditioned?: boolean };

// Melbourne tram fleet numbers encode the class; ranges per the fleet diagram.
// `image` is the basename of the diagram in /public/trams.
export function tramInfo(vehicleId: string): TramClass | null {
  const n = parseInt(vehicleId, 10);
  if (Number.isNaN(n)) return null;
  if (n >= 856 && n <= 1020) return { label: "W8-Class", image: "w" };
  if (n >= 116 && n <= 230) return { label: "Z-Class", image: "z" };
  if (n >= 232 && n <= 300) return { label: "A-Class", image: "a" };
  if (n >= 2003 && n <= 2132) return { label: "B-Class", image: "b", airConditioned: true };
  if (n >= 3001 && n <= 3036) return { label: "C1-Class", image: "c1", accessible: true, airConditioned: true };
  if ([5103, 5106, 5111, 5113, 5123].includes(n))
    return { label: "C2-Class", image: "c2", accessible: true, airConditioned: true };
  if (n >= 3501 && n <= 3538) return { label: "D1-Class", image: "d1", accessible: true, airConditioned: true };
  if (n >= 5001 && n <= 5021) return { label: "D2-Class", image: "d2", accessible: true, airConditioned: true };
  if ([6018, 6019, 6023, 6029, 6030, 6043, 6059].includes(n))
    return { label: "E1.5-Class", image: "e", accessible: true, airConditioned: true };
  if (n >= 6001 && n <= 6050) return { label: "E1-Class", image: "e", accessible: true, airConditioned: true };
  if (n >= 6051 && n <= 6100) return { label: "E2-Class", image: "e", accessible: true, airConditioned: true };
  return null;
}
