/** One TramTracker stop, normalised: our shape, not either service's.
 *
 *  ws3's GetStopInformation carries the facilities (accessibility, shelter, fare zone, connections); the
 *  .ashx controllers carry the name, flag number and suburb, and return 0 or null for everything else. The
 *  wire types stay separate (types/tramtracker vs types/tramtracker-ashx); this is the one layer where
 *  they meet, with a mapper per service (ws3StopToTtStop, ashxStopToTtStop).
 *
 *  Absent means not known, never false or zero: ashx can't say whether a stop is accessible, so callers
 *  should show nothing for an absent field rather than a negative. */
export type TtStop = {
  /** Human text, e.g. "towards City". */
  cityDirection?: string;
  // ─── ws3 only ──────────────────────────────────────────────────────────────
  /** Within the CBD grid. */
  cityStop?: boolean;
  /** Comma-separated service lists as TramTracker writes them; resolved to GTFS ids further up. */
  connectingBuses?: string | null;
  connectingTrains?: string | null;
  connectingTrams?: string | null;
  /** The stop's name without its number ("Bell St") — ashx's route listing only. */
  description?: string;
  /** Certified accessible. */
  easyAccess?: boolean;

  /** The number on the physical stop flag ("45", "D1"). Agrees with the GTFS name's "#45" suffix on 1,635
   *  of 1,640 mapped stops; the exceptions are the transposed pairs in the stop-map audit. */
  flagStopNo?: string;
  /** Inside the Free Tram Zone. */
  freeZone?: boolean;
  /** Absent from ashx, which answers 0,0 from both its stop calls. */
  lat?: number;
  lon?: number;
  name: string;
  /** Raised / level-access platform. */
  platformStop?: boolean;
  shelter?: boolean;
  /** Which service answered. ashx fills name, flagStopNo, cityDirection, description and suburb; every
   *  other field is ws3's alone, which is why accessibility and connections go quiet in a ws3 outage. */
  source: TtStopSource;
  /** Metres. Absent when unknown (ws3 says 0 for that). */
  stopLength?: number;
  /** TramTracker's own stop id — neither the GTFS stop_id nor the PTV id. */
  stopNo: number;
  /** ashx's route listing only. */
  suburb?: string;
  /** A Yarra Trams shelter specifically. */
  ytShelter?: boolean;
  /** Fare zones, e.g. "0,1". */
  zones?: string;
};

export type TtStopSource = "ws3" | "ashx";
