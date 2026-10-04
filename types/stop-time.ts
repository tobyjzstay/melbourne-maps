/** One scheduled call at a stop — a row of `stop_times`, as the app holds it.
 *
 *  Normalised from the feed's own row (`GtfsStopTime`), the same way Stop, Route, Shape and Trip are.
 *  `trip_id` is not here: it is the trip you asked about. `stop_headsign`, `pickup_type` and
 *  `drop_off_type` are not here either — nothing in the app reads them. */
export type StopTime = {
  /** Scheduled arrival, as the feed states it (HH:MM:SS, may exceed 24:00 on a service day). */
  arrival?: string;
  departure?: string;
  sequence: number;
  /** The shape this call belongs to, when the answer spans several — a merged variant's union. */
  shapeId?: string;
  /** Stations the trip runs PAST between this call and the next: an express or limited-stops run.
   *
   *  NOT from stop_times. It comes from the `skips` table, which records per (route, direction, from,
   *  to) which stations a run between those two omits. It lives on the call because that is what it
   *  describes — the gap after this one.
   *
   *  Ids only. They are stops like any other, so the timeline resolves them through the same by-id
   *  stop lookup it already makes for the calls themselves, and they ride in that batch rather than
   *  arriving as embedded records nothing else can reuse. */
  skipped?: string[];
  stopId: string;
};
