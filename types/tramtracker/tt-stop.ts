/** One TramTracker stop, normalised — OUR shape, not either service's.
 *
 *  Both services describe the same physical stop and NEITHER describes all of it. ws3's
 *  GetStopInformation carries the facilities (accessibility, shelter, fare zone, connecting services);
 *  the .ashx controllers carry the name, the flag number, the suburb — and return 0 or null for
 *  everything else, whichever of their two stop calls you ask. This is the single type the app works
 *  in, with a mapper per service (ws3StopToTtStop, ashxStopToTtStop).
 *
 *  The WIRE types stay separate (types/tramtracker vs types/tramtracker-ashx) — a field present in one
 *  service says nothing about the other, and each is verified against its own service. This is the layer
 *  where they meet, and the only one that should be merged. Mapping ashx responses into ws3's wire types
 *  (as asWs3Board and friends still do) makes one service's dialect the app's internal currency, which
 *  is how a ws3-only field ends up faked as an empty string.
 *
 *  ABSENT MEANS NOT KNOWN — never false, never zero. ashx cannot say whether a stop is accessible, and
 *  rendering its silence as "not accessible" would be inventing an answer out of which service happened
 *  to be up. Callers should show nothing for an absent field rather than a negative. */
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

  /** The number on the physical stop flag ("45", "D1"). The GTFS stop name carries the same number as a
   *  "#45" suffix, and the two agree on 1,635 of 1,640 mapped stops — the exceptions are the transposed
   *  pairs in the stop-map audit, where TramTracker is the one that disagrees with its own coordinates. */
  flagStopNo?: string;
  /** Inside the Free Tram Zone. */
  freeZone?: boolean;
  /** TramTracker's own coordinate. Absent from ashx, which answers 0,0 from both its stop calls — null
   *  island, not a position. */
  lat?: number;
  lon?: number;
  name: string;
  /** Raised / level-access platform. */
  platformStop?: boolean;
  shelter?: boolean;
  /** Which service answered. ashx fills name, flagStopNo, cityDirection, description and suburb; every
   *  other field here is ws3's alone. Worth carrying: during the ws3 outage the panel's accessibility
   *  and connections go quiet, and this is what says why. */
  source: TtStopSource;
  /** Platform length in metres. Absent when unknown — ws3 says 0 for that, which is not a length. */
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
