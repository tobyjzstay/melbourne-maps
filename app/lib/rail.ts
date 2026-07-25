// Rail-network overlay categories. A single category is shown at a time (segmented
// selector in the filter panel); each maps to a maplibre filter over the GeoJSON
// the /api/railnetwork endpoint emits (properties: gauge, usage, service).

export type RailCategory = "whole" | "standard" | "broad";

export const RAIL_CATEGORIES: { value: RailCategory; label: string }[] = [
  { value: "whole", label: "Whole rail network" },
  { value: "standard", label: "Standard gauge" },
  { value: "broad", label: "Broad gauge" },
];

// Normalise an OSM `gauge` tag (mm, may be a `;`-joined dual value) to a bucket.
export function gaugeBucket(gauge: string | undefined): "broad" | "standard" | "dual" | "narrow" | "other" {
  if (!gauge) return "other";
  const has1600 = gauge.includes("1600");
  const has1435 = gauge.includes("1435");
  if (has1600 && has1435) return "dual";
  if (has1600) return "broad";
  if (has1435) return "standard";
  if (gauge.includes("1067") || gauge.includes("1000") || gauge.includes("762")) return "narrow";
  return "other";
}

// maplibre filter expression selecting the ways in a category, over feature
// properties { gauge: <bucket>, usage: <raw|"">, service: <raw|null> }.
// Tourist/heritage operations are excluded from every view.
export function railFilter(cat: RailCategory): unknown[] {
  const notTourist = ["!=", ["get", "usage"], "tourism"];
  switch (cat) {
    case "standard":
      return ["all", ["match", ["get", "gauge"], ["standard", "dual"], true, false], notTourist];
    case "broad":
      return ["all", ["match", ["get", "gauge"], ["broad", "dual"], true, false], notTourist];
    case "whole":
    default:
      return notTourist;
  }
}
