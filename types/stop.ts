import type { RouteId } from "@/generated/route-ids";
import type { StationId } from "@/generated/station-ids";
import type { GtfsStop, LocationType } from "@/types/gtfs/stop";
import type { Trip } from "@/types/gtfs/trip";
import type { TtStop } from "@/types/tramtracker/tt-stop";

/** A stop as the app holds it — the shape /api/stops serves for EVERY stop, and the one the map, the
 *  search index and the panel header work in.
 *
 *  Normalised at ingest (scripts/build-stop-fields.ts) from the feed's own row, which is `GtfsStop`.
 *  Nothing downstream of the ingest reads GTFS's spelling.
 *
 *  This is the LIST half of the payload deliberately: it is multiplied by 28,884, so a field that only
 *  one stop at a time ever needs belongs in `StopDetail` instead. */
export type Stop = {
  feed?: string;
  id: GtfsStop["stop_id"];
  lat?: GtfsStop["stop_lat"];
  locationType?: LocationType;
  lon?: GtfsStop["stop_lon"];
  /** Route-type strings (canonical mode per feed folder) that serve this stop. A stop shared by metro +
   *  regional rail carries both, so it stays visible while either mode is enabled. */
  modes?: string[];
  /** The stop's name as the app shows it. TramTracker's own form for a tram stop it knows
   *  ("St Georges Rd & Miller St") — cleaner than the feed's "A/B #n", and what the stop's own signage
   *  says — and the feed's name everywhere else. Resolved at ingest, so there is ONE name: callers do
   *  not choose between sources, and the "#45" the feed buries in its version is already parsed out
   *  into `stopNumber`. */
  name?: GtfsStop["stop_name"];
  parentStation?: GtfsStop["stop_id"];
  platformCode?: GtfsStop["platform_code"];
  /** The PTV Timetable API's id for this stop — a DIFFERENT numbering from `id` and many-to-one against
   *  it: GTFS numbers each platform, PTV numbers the station, so Flinders Street's seven platforms are
   *  all 1071 and Southern Cross packs 18 stops into 1181. Needed wherever PTV's answers are matched to
   *  ours by identity rather than list order — the stop timeline, the departures bridge, the bus flag
   *  number in search. */
  ptvId?: number;
  stopCode?: GtfsStop["stop_code"];
  /** The number on the physical stop flag — "45", "D2", "53A". Tram stops only, parsed at ingest from
   *  the feed's "#45" suffix or "53A-" prefix. The same quantity TramTracker calls flagStopNo, and the
   *  two agree on 1,635 of 1,640 mapped stops. Here rather than under `tramTracker` because search
   *  matches it across every stop. */
  stopNumber?: string;
};

/** Everything about ONE stop — what /api/stops?stop_id= answers.
 *
 *  These fields are held back from the list for the same reason each time: they are read only for the
 *  stop you clicked, and multiplying them by 28,884 cost more than fetching them on the click. */
export type StopDetail = Stop & {
  /** What else you can get to from this stop: the connecting routes as GTFS route_ids and the
   *  connecting railway stations as station ids, in one list.
   *
   *  Flat rather than split by kind because every consumer merges them anyway — the Connections grid
   *  sorts routes and stations into one order (see orderIcons), so four arrays were a shape nothing
   *  wanted. Which kind an id is, is a lookup, not a guess: a route_id is in the route map, a station id
   *  is a value of the generated StationId union.
   *
   *  Resolved server-side from TramTracker's own comma-separated NUMBERS ("109,11,12,48"), which is why
   *  this is tram stops only and null elsewhere. A number nothing resolves to is dropped — see
   *  resolveConnections. The raw strings stay on `tramTracker`. */
  connections?: (RouteId | StationId)[] | null;
  /** The one travel direction the trips calling here indicate (0 Outbound / 1 Inbound), absent where
   *  they disagree — a terminus, a loop, or a junction two routes run through opposite ways. GTFS puts
   *  direction on a trip and never on a stop; derived at ingest. Drives the Inbound/Outbound chip. */
  directionId?: Trip["direction_id"];
  levelId?: GtfsStop["level_id"];
  /** TramTracker's own record of this stop — facilities, fare zone, its flag number, and the connection
   *  lists as TramTracker writes them. Only tram stops have one (1,662 of 28,884); null everywhere
   *  else. Merged across the stop's TramTracker StopNo(s), and fed by whichever service answered — see
   *  TtStop. */
  tramTracker?: TtStop | null;
  /** The feed's PTV link. `ptvId` is the only part of it anything reads; kept here because it is the
   *  record, not because something wants it. */
  url?: GtfsStop["stop_url"];
  /** Accessibility, as the feed states it. Read for the selected stop's chip and for the stops of ONE
   *  trip at a time in the stop timeline — which fetches its stops by id — so it does not need to be
   *  multiplied across all 28,884. */
  wheelchairBoarding?: GtfsStop["wheelchair_boarding"];
};
