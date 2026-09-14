// Which weekly GTFS feed describes a given date.
//
// The store holds every feed we have ingested as a LAYER. They overlap heavily — each publication
// describes about three months — so most dates are covered by several layers at once and something has
// to choose between them. The eight feeds on disk:
//
//   layer 1  2025-03-13 → 2025-06-15      layer 5  2026-07-30 → 2026-11-01
//   layer 2  2025-11-13 → 2026-02-15      layer 6  2026-08-06 → 2026-11-08
//   layer 3  2026-06-18 → 2026-09-20      layer 7  2026-08-13 → 2026-11-15
//   layer 4  2026-07-02 → 2026-10-04      layer 8  2026-09-03 → 2026-12-06
//
// They are not contiguous: nothing describes 2025-06-16 → 2025-11-12 or 2026-02-16 → 2026-06-17, and
// coverageGaps below reports those rather than letting a neighbouring feed answer for them.
//
// THE RULE: the NEWEST layer whose coverage contains the date. Nothing else is sound —
//
//  · the newest layer outright is wrong for a date it never described (asking about 8 August, which
//    only layer 1 covers, would return nothing at all);
//  · the oldest is wrong for a date a later feed revised, which is the normal case — a timetable change
//    published on 8 September is the authority for 15 September, not the version superseded three weeks
//    earlier;
//  · anything keyed on when the feed was PUBLISHED is not available HERE. The zips carry no
//    feed_info.txt, so there is no publisher-declared version or validity window. The file timestamps
//    inside each zip do give a publication date, and it matches covers_from on every feed we hold — but
//    it is not in the store, and coverage says the same thing, so the rule uses coverage.
//
// Coverage comes from the layer's own calendar.txt (min start_date … max end_date), which is the only
// statement each feed makes about the span it is describing.
//
// A date outside every layer has NO answer, and that is returned rather than approximated. Before the
// oldest feed we genuinely do not know what ran; past the newest we do not yet know. Substituting the
// nearest layer would present a timetable for a date it never claimed to cover.

/** A layer, as the resolver needs it. `id` ascends with ingest order, so a higher id is a later feed —
 *  an invariant of the store, enforced at ingest (build-gtfs-layers.ts refuses a feed older than the
 *  newest one held, because every reader of a layer id would silently invert around it). */
export type Layer = {
  /** YYYYMMDD, inclusive — the earliest start_date in the layer's calendar. */
  coversFrom: string;
  /** YYYYMMDD, inclusive — the latest end_date in the layer's calendar. */
  coversTo: string;
  id: number;
};

/** Does this layer claim to describe `date` (YYYYMMDD)? */
export function layerCovers(layer: Layer, date: string): boolean {
  return date >= layer.coversFrom && date <= layer.coversTo;
}

/**
 * The layer that describes `date` (YYYYMMDD), or null when no layer covers it.
 *
 * Dates are compared as strings, which is safe for zero-padded YYYYMMDD and keeps the service day out of
 * timezone arithmetic — a GTFS service date is a calendar label, not an instant.
 */
export function layerForDate(layers: Layer[], date: string): Layer | null {
  let best: Layer | null = null;
  for (const layer of layers)
    if (layerCovers(layer, date) && (!best || layer.id > best.id)) best = layer;
  return best;
}

/** Every layer covering `date`, newest first. For diagnostics: which feeds disagreed about a day. */
export function layersForDate(layers: Layer[], date: string): Layer[] {
  return layers
    .filter((layer) => layerCovers(layer, date))
    .sort((a, b) => b.id - a.id);
}

/** The span the store can answer for at all — the union of its layers. Null when there are none. */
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
 * Dates inside the store's overall span that NO layer covers.
 *
 * A gap means a week was never archived, and it matters because the rule returns nothing there while the
 * dates either side answer normally — which looks like a bug rather than missing data. Reported as
 * [from, to] pairs, inclusive. Cheap: it walks layer boundaries, not days.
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

/** YYYYMMDD → the day after, via UTC so no local calendar gets involved. */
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
