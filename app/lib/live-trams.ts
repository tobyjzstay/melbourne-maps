import React from "react";
import { RememberedTram, TramSighting, UnplacedTram } from "@/types/tram-sweep";
import { getLiveTrams } from "../util";

// The network-wide live tram picture, shared by every component that wants it.
//
// A module-level store rather than a hook-local fetch because the sweep behind it is expensive (~300
// upstream board calls) and several places want the same answer at once — the search list, the fleet
// panel. A per-component hook would either duplicate that work or need a provider threaded through the
// tree; this is the same publish/subscribe shape the sheet heights and the corrected tram pattern use.
//
// Polling starts when the first POLLING consumer mounts and stops when the last unmounts, so a page that
// never asks for live trams never triggers a sweep; subscribing alone is free (see useLiveTrams).

/** Keyed by fleet number as a STRING, because that's what a search result and a GTFS-RT vehicle id are. */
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

const EMPTY: LiveTrams = {
  byFleet: new Map(),
  remembered: new Map(),
  unplaced: new Map(),
  sweptAt: null,
  positionsAt: null,
  loading: true,
};
// How stale the server's position batch has to be before another vehicle-position batch triggers a
// re-fetch. Batches arrive every ~5s; asking more often than the server recomputes just re-downloads an
// identical ~160KB payload (~400KB in peak).
//
// Measured against the SERVER's `positionsAt`, not against when this client last asked. Two independent
// clocks beat against each other: out of phase, the client asks, gets a batch the server won't refresh
// yet, and then waits another full interval — observed drifting to 25s between updates on a 15s
// interval, with responses arriving 9s stale. Keyed off the server's own clock there is only one
// interval, and every response is a batch computed for that request.
//
// Kept in step with POSITION_REFRESH_MS on the server rather than imported, because this module is
// client-side and importing the sweep would drag node:sqlite into the browser bundle.
const REFRESH_MS = 15_000;
// Fallback cadence for the very first fetch and for a store that has never seen a batch. Matches
// REFRESH_MS, so a store with no batch to measure against still asks on the same beat.
const WATCHDOG_MS = 15_000;

// The archived instant the store is showing, or null for the live sweep. Module-level like the rest of
// the store: every consumer must see the same moment, and a snapshot that only some of them had would be
// worse than no snapshot at all. Debug-only — see HistoryContext.
let historyAt: number | null = null;
/** The tram whose panel is open, if any — the only one the server sends per-stop predictions for.
 *  Last writer wins, because only one vehicle can be selected at a time. */
let detailFleet: string | null = null;

let state: LiveTrams = EMPTY;
const listeners = new Set<() => void>();
let pollers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight = false;

function emit() {
  for (const listener of listeners) listener();
}

async function refresh() {
  // The sweep can take seconds; overlapping polls would stack up requests for the same answer.
  if (inflight) return;
  inflight = true;
  try {
    const askedFor = historyAt;
    const askedDetail = detailFleet;
    const sweep = await getLiveTrams(askedFor, askedDetail);
    // The picker moved while this was in flight; the answer is about the wrong moment now.
    if (askedFor !== historyAt) return;
    if (sweep) {
      state = {
        byFleet: new Map(
          sweep.trams.map((tram) => [String(tram.vehicleNo), tram]),
        ),
        remembered: new Map(
          (sweep.remembered ?? []).map((tram) => [
            String(tram.vehicleNo),
            tram,
          ]),
        ),
        unplaced: new Map(
          (sweep.unplaced ?? []).map((tram) => [String(tram.vehicleNo), tram]),
        ),
        sweptAt: sweep.sweptAt,
        positionsAt: sweep.positionsAt ?? null,
        loading: false,
      };
    } else {
      // Keep the last good picture; only clear `loading` so callers stop waiting on a first result.
      state = { ...state, loading: false };
    }
    emit();
  } finally {
    inflight = false;
  }
  scheduleNext();
}

/** Ask again exactly when the server's batch expires.
 *
 *  The batch trigger alone can only notice expiry when a vehicle batch happens to land, and those arrive
 *  every ~5s — so an update due at 15s was picked up at 16-19s. Scheduling against the batch's own
 *  lifetime removes that quantisation; the batch path stays as the thing that keeps the two in step when
 *  the server recomputes off-cycle. */
function scheduleNext() {
  if (timer) clearTimeout(timer);
  timer = null;
  // A past instant does not change, so there is nothing to poll for — one fetch answers it forever.
  if (pollers === 0 || historyAt != null) return;
  const age = state.positionsAt
    ? Date.now() - Date.parse(state.positionsAt)
    : null;
  // A little PAST expiry, not exactly on it: landing on the boundary loses a race against the server's
  // own window often enough to show up as an occasional double-length gap (15s, 20s, 15s, 20s).
  //
  // The margin has to cover the round trip AND any skew between this clock and the server's, since `age`
  // compares the server's `positionsAt` against Date.now() here. At 400ms it didn't: the client asked
  // marginally early, got the batch it already had, and re-asked seconds later — requests arriving in
  // pairs (30s, 3s, 31s, 3s…), i.e. 3.1/min instead of 2, each one a ~560KB response.
  const wait =
    age == null ? WATCHDOG_MS : Math.max(250, REFRESH_MS - age + 2_000);
  timer = setTimeout(() => void refresh(), wait);
}

// Subscribing and polling are separate because a consumer can need one without the other. The search
// list wants to re-render when a sweep lands, but it must not START one just by being mounted — a tram
// only reaches its live-vehicle index because the MAP is already sweeping. Tying the two together made
// the two mutually dependent (the index needs the sweep; the poll gate needed the index).
function addListener(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Advance the tram picture now that a new vehicle-position batch has landed.
 *
 *  The estimates are only worth anything next to the reported vehicles, so they move on the same beat —
 *  but only every REFRESH_MS, matching how often the server recomputes them. A batch arriving inside that
 *  window is ignored: the response would be byte-identical and it is not a small one.
 *
 *  A no-op with no polling consumer, so a page that never asked for live trams still never triggers a
 *  sweep. */
export function refreshFromVehicleBatch() {
  if (pollers === 0 || historyAt != null) return;
  if (
    state.positionsAt &&
    Date.now() - Date.parse(state.positionsAt) < REFRESH_MS
  )
    return;
  void refresh();
}

/**
 * Point the store at an archived instant, or back at the live sweep.
 *
 * Clears the picture first rather than letting the old one linger under the new timestamp: the two
 * describe different moments, and a tram from the live sweep sitting in a 2pm-last-Tuesday snapshot
 * until the fetch lands is a marker that was never there. `loading` goes true with it, so callers that
 * distinguish "no trams" from "not yet" keep doing so across the switch.
 */
export function setTramHistoryAt(at: number | null) {
  if (at === historyAt) return;
  historyAt = at;
  state = EMPTY;
  emit();
  if (pollers > 0) void refresh();
  else if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function requestPolling() {
  pollers++;
  if (pollers === 1) void refresh(); // schedules the next itself
  return () => {
    pollers--;
    if (pollers === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

/** Every tram currently running, by fleet number. Client-only; the SSR snapshot is empty + loading.
 *
 *  Always subscribes, so a caller re-renders when a sweep lands. `poll` decides whether it also DRIVES
 *  one, and callers should use it: a sweep is ~300 upstream board calls, so a component that merely might
 *  need live trams would otherwise start one on every page load and keep it going every 30s for the life
 *  of the tab. A non-polling caller still reads whatever another caller's sweep produced. */
export function useLiveTrams(poll = true, detail?: string | null): LiveTrams {
  // Asking for a tram's predictions re-fetches at once rather than waiting for the next batch: the
  // panel has just opened, and the estimates it needs were deliberately left out of the last response.
  React.useEffect(() => {
    if (detail === undefined || detail === detailFleet) return;
    detailFleet = detail ?? null;
    if (detailFleet) void refresh();
  }, [detail]);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const stopListening = addListener(listener);
      const stopPolling = poll ? requestPolling() : null;
      return () => {
        stopListening();
        stopPolling?.();
      };
    },
    [poll],
  );
  return React.useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY,
  );
}
