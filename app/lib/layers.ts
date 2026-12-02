// Which weekly GTFS feed (layer) describes a given date. Each publication covers about three months, so
// most dates are covered by several layers, and there are holes (2025-06-16 → 2025-11-12) that
// coverageGaps reports.
//
// The rule: the newest layer whose coverage contains the date. The newest outright is wrong for a date
// it never described; the oldest is wrong for a date a later feed revised (the normal case). Publication
// date isn't in the store (no feed_info.txt), and matches covers_from anyway.
//
// Coverage is the layer's own calendar.txt (min start_date … max end_date). A date outside every layer
// returns no answer rather than the nearest layer's timetable.

/** `id` ascends with ingest order, so a higher id is a later feed: enforced at ingest
 *  (build-gtfs-layers.ts refuses a feed older than the newest held, since every reader would invert
 *  around it). */
export type Layer = {
  /** YYYYMMDD, inclusive: the earliest start_date in the layer's calendar. */
  coversFrom: string;
  /** YYYYMMDD, inclusive: the latest end_date in the layer's calendar. */
  coversTo: string;
  id: number;
};

export function layerCovers(layer: Layer, date: string): boolean {
  return date >= layer.coversFrom && date <= layer.coversTo;
}

/**
 * The layer that describes `date` (YYYYMMDD), or null when none covers it. Compared as strings: safe for
 * zero-padded YYYYMMDD, and a service date is a calendar label, not an instant.
 */
export function layerForDate(layers: Layer[], date: string): Layer | null {
  let best: Layer | null = null;
  for (const layer of layers)
    if (layerCovers(layer, date) && (!best || layer.id > best.id)) best = layer;
  return best;
}

/** Newest first. For diagnostics: which feeds disagreed about a day. */
export function layersForDate(layers: Layer[], date: string): Layer[] {
  return layers
    .filter((layer) => layerCovers(layer, date))
    .sort((a, b) => b.id - a.id);
}

/** The union of the layers. Null when there are none. */
export function layerCoverage(
  layers: Layer[],
): { from: string; to: string } | null {
  if (layers.length === 0) return null;
  let from = layers[0].coversFrom;
  let to = layers[0].coversTo;
  for (const layer of layers) {
    if (layer.coversFrom < from) from = layer.coversFrom;
    if (layer.coversTo > to) to = layer.coversTo;
  }
  return { from, to };
}

/**
 * Dates inside the store's overall span that no layer covers, i.e. a week never archived. Inclusive
 * [from, to] pairs; walks layer boundaries, not days.
 */
export function coverageGaps(layers: Layer[]): { from: string; to: string }[] {
  if (layers.length === 0) return [];
  const sorted = [...layers].sort((a, b) =>
    a.coversFrom.localeCompare(b.coversFrom),
  );
  const gaps: { from: string; to: string }[] = [];
  let reach = sorted[0].coversTo;
  for (const layer of sorted.slice(1)) {
    if (layer.coversFrom > nextDay(reach))
      gaps.push({ from: nextDay(reach), to: previousDay(layer.coversFrom) });
    if (layer.coversTo > reach) reach = layer.coversTo;
  }
  return gaps;
}

/** YYYYMMDD → the day after, via UTC so no local calendar is involved. */
function nextDay(date: string): string {
  return shift(date, 1);
}

function previousDay(date: string): string {
  return shift(date, -1);
}

function shift(date: string, days: number): string {
  const at = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(4, 6)) - 1,
    Number(date.slice(6, 8)) + days,
  );
  const d = new Date(at);
  return (
    `${d.getUTCFullYear()}` +
    `${d.getUTCMonth() + 1}`.padStart(2, "0") +
    `${d.getUTCDate()}`.padStart(2, "0")
  );
}
