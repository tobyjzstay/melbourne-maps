// Coerce a value to a number, unwrapping protobuf.js Long objects (used for 64-bit ints in the
// GTFS-realtime feeds). Null/undefined → 0.
export function num(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "object" && "toNumber" in (value as object))
    return (value as { toNumber: () => number }).toNumber();
  return Number(value);
}
