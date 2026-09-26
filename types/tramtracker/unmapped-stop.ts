// A stop TramTracker serves that the bridge (app/lib/tram-stops.ts) has no GTFS id for — an explicit
// `null` there. TramTracker's own record of it, which is all there is: no GTFS stop means no verified
// coordinate, no stop_times and no marker of its own. Served by /api/tramtracker/unmapped-stops and
// indexed by search, so one can still be found, drawn and opened like any other stop.
export type UnmappedTramStop = {
  flagStopNo: string | null; // the number on the physical stop flag ("36")
  lat: number; // TramTracker's coordinate, unverified against GTFS — there is nothing to verify against
  lon: number;
  name: string; // TramTracker's name ("Salisbury St & Pascoe Vale Rd")
  stopNo: number;
};
