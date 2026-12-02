/** One scheduled call at a stop: a `stop_times` row, normalised from `GtfsStopTime`. No `trip_id` (it
 *  is the trip you asked about), and no headsign/pickup/drop-off fields, which nothing reads. */
export type StopTime = {
  /** As the feed states it: HH:MM:SS, may exceed 24:00 on a service day. */
  arrival?: string;
  departure?: string;
  sequence: number;
  /** The shape this call belongs to, when the answer spans several — a merged variant's union. */
  shapeId?: string;
  /** Stations the trip runs past between this call and the next (an express run), from the `skips`
   *  table, not stop_times. Ids only, resolved in the timeline's by-id stop batch with the calls. */
  skipped?: string[];
  stopId: string;
};
