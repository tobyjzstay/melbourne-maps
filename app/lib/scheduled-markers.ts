import React from "react";
import { useFrozenAt } from "@/app/hooks/useClock";
import type { ScheduledPosition } from "@/app/api/scheduled-positions";

/** WHERE EVERY VEHICLE SHOULD BE, polled for the map.
 *
 *  The server recomputes these every 15s (see app/api/scheduled-positions.ts) from each trip's timetable
 *  and whatever lateness GTFS-R publishes for it, so asking faster returns the same answer. One store for
 *  the whole app rather than a fetch per consumer, for the same reason the tram sweep has one: it is a
 *  single shared snapshot, and the map is the only thing that needs it.
 *
 *  These are ESTIMATES and the map treats them as such — drawn as ghosts, and (for a vehicle that has a
 *  fix) only once that fix has gone stale. Measured against fresh fixes they sit a median ~300m out for a
 *  bus and ~500m for a metro train, against ~125m for the TramTracker estimates: a minute-resolution
 *  timetable and a handful of published delays cannot match a per-stop prediction. Which is why they are
 *  the fallback rather than the default — see the merge in app/map/maps.tsx. Trams are included, and for
 *  the same reason they rank BELOW TramTracker there and above the raw feed fix. */

export type ScheduledMarkers = {
  /** When the server computed them, ISO. Null before the first response. */
  at: string | null;
  /** Keyed by trip, for the trips no vehicle is reporting a position for. */
  byTripId: Map<string, ScheduledPosition>;
  byVehicleId: Map<string, ScheduledPosition>;
  /** Vehicles whose run the TIMETABLE says has finished — the one thing here that is not a position.
   *  The map drops a marker that is both on this list and no longer reporting; see the finished-run gate
   *  in app/map/vehicles.tsx and planEnded for why the schedule answers this better than the shape
   *  metadata the map used to derive an end from. */
  ended: Set<string>;
  /** Trams the schedule pass found standing at one end of their run — TramTracker's AtLayover, inferred.
   *  Unioned with the sweep's own layovers in app/map/maps.tsx, which is where the map hides them. */
  layover: Set<string>;
  /** Vehicles whose trip is absent from the static feed, so no plan and no shape can date their run —
   *  see the unschedulable gate in app/map/vehicles.tsx. */
  unschedulable: Set<string>;
};

const EMPTY: ScheduledMarkers = {
  at: null,
  byVehicleId: new Map(),
  byTripId: new Map(),
  ended: new Set(),
  layover: new Set(),
  unschedulable: new Set(),
};

let state: ScheduledMarkers = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let subscribers = 0;

/** In step with the server's own recompute. */
const REFRESH_MS = 15_000;

async function load(): Promise<void> {
  try {
    const response = await fetch("/api/scheduled-positions");
    if (!response.ok) return;
    const body = (await response.json()) as {
      at: string;
      ended?: string[];
      layover?: string[];
      unschedulable?: string[];
      vehicles: ScheduledPosition[];
    };
    const byVehicleId = new Map<string, ScheduledPosition>();
    const byTripId = new Map<string, ScheduledPosition>();
    for (const entry of body.vehicles ?? []) {
      if (entry.source === "vehicle" && entry.vehicleId)
        byVehicleId.set(entry.vehicleId, entry);
      else if (entry.source === "trip") byTripId.set(entry.tripId, entry);
    }
    state = {
      at: body.at,
      byVehicleId,
      byTripId,
      ended: new Set(body.ended ?? []),
      layover: new Set(body.layover ?? []),
      unschedulable: new Set(body.unschedulable ?? []),
    };
    for (const listener of listeners) listener();
  } catch {
    // A failed poll leaves the previous snapshot in place: an estimate a few seconds old is better than
    // dropping every ghost off the map for one bad response.
  }
}

/** These estimates CANNOT time-travel, and say so rather than lying.
 *
 *  Every other layer answers for the instant the debug picker holds: the sweep replays archived
 *  TramTracker, the vehicle feed replays archived GTFS-R. This one is computed from the live feeds'
 *  delays for metro, bus and V/Line — none of which are archived (archive-trams.ts captures the TRAM
 *  feeds only) — so there is nothing to recompute a past moment from. Drawing the live snapshot over a
 *  historical map would put this afternoon's trains on last Friday, which is the one reading of a
 *  marker that can't be argued with, so the layer goes empty instead and the map draws no schedule
 *  ghosts while an instant is held. */
export function useScheduledMarkers(poll = true): ScheduledMarkers {
  const frozen = useFrozenAt() != null;
  const subscribe = React.useCallback(
    (listener: () => void) => {
      listeners.add(listener);
      if (poll && !frozen) {
        subscribers++;
        if (!timer) {
          void load();
          timer = setInterval(() => void load(), REFRESH_MS);
        }
      }
      return () => {
        listeners.delete(listener);
        if (!poll || frozen) return;
        subscribers--;
        if (subscribers === 0 && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    [poll, frozen],
  );
  const live = React.useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY,
  );
  return frozen ? EMPTY : live;
}
