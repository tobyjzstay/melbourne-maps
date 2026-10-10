import type {
  RememberedTram,
  TramSighting,
  UnplacedTram,
} from "@/types/tram-sweep";

/**
 * TRAMTRACKER'S LIVE SWEEP, AND WHAT IS LEFT OF IT.
 *
 * The store that polled /api/tramtracker/live is gone — see TRAMTRACKER_ENABLED. It held every tram
 * TramTracker could see, advanced between sweeps by interpolating along a stop plan, and the map, the
 * search rows and the information panel all read positions and headboards from it. None of that was
 * GTFS-R: a board sighting is a prediction, and a position derived from one is an estimate.
 *
 * What remains is the shape the surviving callers still name, answered empty, plus the two
 * history/debug entry points that have nothing to do with the live feed.
 */

export type LiveTrams = {
  byFleet: Map<string, TramSighting>;
  /** True until the first response lands, so a caller can hold off on "not running" for an unknown tram. */
  loading: boolean;
  /** When the server last recomputed the interpolated positions. Drives when to ask again — see
   *  refreshFromVehicleBatch. */
  positionsAt: string | null;
  /** Trams the boards named earlier but not in this sweep — their last known identity (see
   *  RememberedTram). Every surface falls back to this, so a tram TramTracker has stopped describing
   *  keeps the route, variant and destination it last showed instead of each surface guessing its own. */
  remembered: Map<string, RememberedTram>;
  sweptAt: string | null;
  /** Trams TramTracker names but won't place — its route and nothing else, never a position. Covers an
   *  empty run (the City Circle, and any tram it declines to describe) as well as a stale one. See
   *  UnplacedTram. */
  unplaced: Map<string, UnplacedTram>;
};

const EMPTY_LIVE_TRAMS: LiveTrams = {
  byFleet: new Map(),
  loading: false,
  positionsAt: null,
  remembered: new Map(),
  sweptAt: null,
  unplaced: new Map(),
};

/** Always empty, and nothing is fetched or polled. */
export function useLiveTrams(_poll = true, _detail?: string | null): LiveTrams {
  return EMPTY_LIVE_TRAMS;
}

/** The tram estimates used to ride the vehicle poll's beat. Nothing to advance now. */
export function refreshFromVehicleBatch() {}

/** Debug time travel still sets this; with no store to re-point it is a no-op. */
export function setTramHistoryAt(_at: number | null) {}
