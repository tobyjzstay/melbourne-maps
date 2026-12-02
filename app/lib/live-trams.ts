import React from "react";
import { RememberedTram, TramSighting, UnplacedTram } from "@/types/tram-sweep";
import { getLiveTrams } from "../util";

// The network-wide live tram picture, shared by every component that wants it. A module-level store because
// the sweep behind it is expensive (~300 upstream board calls) and several places want it at once (search,
// the fleet panel); the same publish/subscribe shape as the sheet heights and corrected tram pattern.
//
// Polling runs while at least one polling consumer is mounted; subscribing alone is free (see
// useLiveTrams).

/** Keyed by fleet number as a string, as a search result and a GTFS-RT vehicle id are. */
export type LiveTrams = {
  byFleet: Map<string, TramSighting>;
  /** True until the first response lands, so a caller can hold off on "not running". */
  loading: boolean;
  /** When the server last recomputed the interpolated positions. See refreshFromVehicleBatch. */
  positionsAt: string | null;
  /** Trams the boards named earlier but not in this sweep, with their last known identity (RememberedTram),
   *  so every surface falls back to the same route, variant and destination. */
  remembered: Map<string, RememberedTram>;
  sweptAt: string | null;
  /** Trams TramTracker names but won't place: route only, never a position. Covers an empty run (the City
   *  Circle) as well as a stale one. See UnplacedTram. */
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
// How stale the server's batch must be before a vehicle-position batch (every ~5s) triggers a re-fetch;
// asking more often re-downloads an identical ~160KB payload.
//
// Measured against the server's `positionsAt`, not when this client last asked: two clocks beating out of
// phase drifted to 25s between updates on a 15s interval, with responses 9s stale.
//
// Kept in step with the server's POSITION_REFRESH_MS rather than imported, which would drag node:sqlite
// into the browser bundle.
const REFRESH_MS = 15_000;
// Cadence for the first fetch and for a store that has never seen a batch.
const WATCHDOG_MS = 15_000;

// The archived instant being shown, or null for live. Module-level so every consumer sees the same moment.
// Debug-only; see HistoryContext.
let historyAt: number | null = null;
/** The tram whose panel is open: the only one the server sends per-stop predictions for. */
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
  // The sweep can take seconds; don't stack requests for the same answer.
  if (inflight) return;
  inflight = true;
  try {
    const askedFor = historyAt;
    const askedDetail = detailFleet;
    const sweep = await getLiveTrams(askedFor, askedDetail);
    // The picker moved while in flight; the answer is for the wrong moment.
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
      // Keep the last good picture; only stop callers waiting on a first result.
      state = { ...state, loading: false };
    }
    emit();
  } finally {
    inflight = false;
  }
  scheduleNext();
}

/** Ask again when the server's batch expires. The batch trigger alone notices expiry only when a ~5s
 *  vehicle batch lands, so an update due at 15s arrived at 16-19s; it still resyncs when the server
 *  recomputes off-cycle. */
function scheduleNext() {
  if (timer) clearTimeout(timer);
  timer = null;
  // A past instant doesn't change: one fetch answers it.
  if (pollers === 0 || historyAt != null) return;
  const age = state.positionsAt
    ? Date.now() - Date.parse(state.positionsAt)
    : null;
  // A little past expiry, covering the round trip and clock skew (`age` compares the server's `positionsAt`
  // with Date.now() here). On the boundary, gaps alternated 15s/20s; at a 400ms margin requests came in
  // pairs (30s, 3s, 31s, 3s…), each a ~560KB response.
  const wait =
    age == null ? WATCHDOG_MS : Math.max(250, REFRESH_MS - age + 2_000);
  timer = setTimeout(() => void refresh(), wait);
}

// Subscribing and polling are separate: the search list re-renders when a sweep lands, but mounting it must
// not start one (a tram reaches its live-vehicle index only because the map is sweeping; tying the two made
// them mutually dependent).
function addListener(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Advance the tram picture after a vehicle-position batch, at most every REFRESH_MS (how often the server
 *  recomputes; inside that window the response is byte-identical). A no-op with no polling consumer. */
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
 * Point the store at an archived instant, or back at live. Clears the picture first, since a live tram
 * lingering in a last-Tuesday snapshot is a marker that was never there; `loading` goes true so "no trams"
 * vs "not yet" holds across the switch.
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
 *  Always subscribes. `poll` decides whether it also drives the sweep (~300 upstream board calls); a
 *  component that only might need live trams should pass false and read another caller's sweep. */
export function useLiveTrams(poll = true, detail?: string | null): LiveTrams {
  // Asking for a tram's predictions re-fetches at once: the panel just opened, and the last response left
  // them out.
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
