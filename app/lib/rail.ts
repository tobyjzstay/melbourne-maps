// Rail-network overlay categories. A single category is shown at a time (segmented
// selector in the filter panel); each maps to a maplibre filter over the GeoJSON
// the /api/railnetwork endpoint emits (properties: gauge, usage, service).

export type RailCategory = "all" | "standard" | "broad";

export const RAIL_CATEGORIES: { value: RailCategory; label: string }[] = [
  { value: "all", label: "All" },
  { value: "standard", label: "Standard" },
  { value: "broad", label: "Broad" },
];

// Normalise an OSM `gauge` tag (mm, may be a `;`-joined dual value) to a bucket.
export function gaugeBucket(
  gauge: string | undefined,
): "broad" | "standard" | "dual" | "narrow" | "other" {
  if (!gauge) return "other";
  const has1600 = gauge.includes("1600");
  const has1435 = gauge.includes("1435");
  if (has1600 && has1435) return "dual";
  if (has1600) return "broad";
  if (has1435) return "standard";
  if (gauge.includes("1067") || gauge.includes("1000") || gauge.includes("762"))
    return "narrow";
  return "other";
}

// maplibre filter expression selecting the ways in a category, over feature
// properties { gauge: <bucket>, usage: <raw|"">, service: <raw|null>, status }.
// Tourist/heritage operations are excluded from every view. The `status=existing`
// guard keeps the future SRL ways (also present in the source, rendered instead by
// the dedicated SRL mode) out of the operational rail overlay.
export function railFilter(cat: RailCategory): unknown[] {
  const notTourist = ["!=", ["get", "usage"], "tourism"];
  const existing = ["==", ["get", "status"], "existing"];
  switch (cat) {
    case "standard":
      return [
        "all",
        existing,
        ["match", ["get", "gauge"], ["standard", "dual"], true, false],
        notTourist,
      ];
    case "broad":
      return [
        "all",
        existing,
        ["match", ["get", "gauge"], ["broad", "dual"], true, false],
        notTourist,
      ];
    case "all":
    default:
      return ["all", existing, notTourist];
  }
}
