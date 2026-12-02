import type { RouteId } from "@/generated/route-ids";
import type { StationId } from "@/generated/station-ids";
import type { GtfsStop, LocationType } from "@/types/gtfs/stop";
import type { Trip } from "@/types/gtfs/trip";
import type { TtStop } from "@/types/tramtracker/tt-stop";

/** A stop as /api/stops serves it for every stop, normalised at ingest (scripts/build-stop-fields.ts)
 *  from `GtfsStop`. Multiplied by 28,884, so a field only the selected stop needs belongs in
 *  `StopDetail`. */
export type Stop = {
  feed?: string;
  id: GtfsStop["stop_id"];
  lat?: GtfsStop["stop_lat"];
  locationType?: LocationType;
  lon?: GtfsStop["stop_lon"];
  /** Route-type strings (canonical mode per feed folder) serving this stop; a stop shared by metro and
   *  regional rail carries both, so it stays visible while either is enabled. */
  modes?: string[];
  /** TramTracker's form for a tram stop it knows ("St Georges Rd & Miller St"), the feed's name
   *  elsewhere. Resolved at ingest, with the feed's "#45" parsed out into `stopNumber`. */
  name?: GtfsStop["stop_name"];
  parentStation?: GtfsStop["stop_id"];
  platformCode?: GtfsStop["platform_code"];
  /** The PTV Timetable API's id, many-to-one against `id`: PTV numbers the station, GTFS each platform
   *  (Flinders Street's seven platforms are all 1071). */
  ptvId?: number;
  stopCode?: GtfsStop["stop_code"];
  /** The number on the physical stop flag ("45", "D2", "53A"). Tram stops only, parsed at ingest from
   *  the feed's "#45" suffix or "53A-" prefix; TramTracker's flagStopNo agrees on 1,635 of 1,640 stops.
   *  Here rather than under `tramTracker` because search matches it across every stop. */
  stopNumber?: string;
};

/** Everything about one stop, as /api/stops?stop_id= answers: fields read only for the clicked stop. */
export type StopDetail = Stop & {
  /** Connecting routes (GTFS route_ids) and railway stations (station ids) in one list, since the
   *  Connections grid orders them together; a route_id is in the route map, a station id in StationId.
   *  Resolved from TramTracker's numbers ("109,11,12,48"), so tram stops only and null elsewhere;
   *  unresolvable numbers are dropped (see resolveConnections). */
  connections?: (RouteId | StationId)[] | null;
  /** The one direction (0 Outbound / 1 Inbound) of the trips calling here, absent where they disagree (a
   *  terminus, a loop, a junction run both ways). GTFS has no stop direction; derived at ingest. */
  directionId?: Trip["direction_id"];
  levelId?: GtfsStop["level_id"];
  /** TramTracker's record of the stop, merged across its StopNo(s). Tram stops only (1,662 of 28,884);
   *  null elsewhere. */
  tramTracker?: TtStop | null;
  /** Only `ptvId` is read from it. */
  url?: GtfsStop["stop_url"];
  wheelchairBoarding?: GtfsStop["wheelchair_boarding"];
};
