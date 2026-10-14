import type { SyncResponse } from "@/types/sync";
import type { Status } from "../lib/status";
import React from "react";
import { SYNC } from "../constants";
import { tryFetch } from "../util";

/**
 * How long past a batch's expiry to ask, rather than exactly on it.
 *
 * The margin has to cover the round trip AND any skew between this clock and the server's, since the
 * age below compares the server's `at` against Date.now() here. Landing on the boundary loses the
 * race often enough to show up as requests arriving in pairs — one that gets the batch it already
 * has, then another moments later. Same reason, same value, as the sweep's (see live-trams).
 */
const MARGIN_MS = 2_000;

/** When there is no batch to measure against — the first request, or a failed one — ask on the
 *  batch's own cadence anyway, so the store still has a beat. */
const WATCHDOG_MS = SYNC.batchMs;

/** Lookups, not lists: every consumer asks about one route id at a time — a filter row for each of
 *  its member routes, the selection for the one it is on. Built once per change rather than per
 *  render, and the collection identity is the signal that something moved. */
export type SyncState = {
  disruptions: Set<string>;
  /** route id → the dot the server decided, for the routes it has evidence for. A route that is
   *  absent is one to fall back to the timetable for — see SyncSections.routes. */
  routeStatus: Map<string, Status>;
  /** Per-shape evidence for the routes `setOpenRoutes` named — the per-variant dots' input. Empty
   *  until a row is expanded. See SyncShapes. */
  shapes: { gtfsr: Set<string>; tracker: Set<string>; unplaced: Set<string> };
};

const NO_SHAPES = {
  gtfsr: new Set<string>(),
  tracker: new Set<string>(),
  unplaced: new Set<string>(),
};

const EMPTY: SyncState = {
  disruptions: new Set(),
  routeStatus: new Map(),
  shapes: NO_SHAPES,
};

// The routes a row is open on. Module-level like the tram sweep's `detailFleet`, and for the same
// reason: the poll is a singleton and the thing that knows what is expanded is a filter row several
// levels away, so the alternative is threading a setter through the tree. Last writer wins — the
// filter panel opens one group at a time.
let openRoutes: string[] = [];
let refreshNow: (() => void) | null = null;

/** Name the routes whose per-shape evidence the poll should carry, and ask again at once.
 *
 *  Called when a route row expands, beside the shapes fetch: the dots for the variants that are about
 *  to appear ride the NEXT sync response rather than a request of their own. */
export function setOpenRoutes(routeIds: string[]): void {
  const next = [...new Set(routeIds)].sort();
  if (next.join(",") === openRoutes.join(",")) return;
  openRoutes = next;
  // The row is on screen now; waiting out the rest of the batch window would show it undotted.
  refreshNow?.();
}

/**
 * The metadata the whole app shares, kept current in ONE request.
 *
 * Call once and share through context — every section has exactly one consumer tree, and a second
 * caller would be a second poll of the same thing.
 *
 * STATELESS: each response is the whole picture, so a lost one costs nothing — the next tick asks the
 * identical question and gets a complete answer. Only ONE request is ever in flight, so two
 * overlapping ones cannot land out of order and leave the older picture standing.
 */
export function useSync(): SyncState {
  const [held, setHeld] = React.useState<SyncState>(EMPTY);
  const inFlight = React.useRef(false);
  /** When the server last BUILT the batch we hold, so the next request can be scheduled against its
   *  expiry rather than a fixed beat of our own. */
  const builtAt = React.useRef<number | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const response = await tryFetch(
          `/api/sync${openRoutes.length ? `?routes=${encodeURIComponent(openRoutes.join(","))}` : ""}`,
        );
        if (cancelled || !response?.ok) return;
        const payload = (await response.json()) as SyncResponse;
        builtAt.current = payload.timestamp;
        // REPLACED WHOLE, never merged. The response is the complete answer, so there is nothing to
        // reconcile and no way to drift from what the server holds — including `shapes`, whose
        // absence is how a closed row stops contributing.
        setHeld({
          disruptions: new Set(payload.disruptions),
          // Buckets in, lookup out: the wire groups route ids under a Status because that is compact,
          // and every reader wants the opposite direction.
          routeStatus: new Map(
            Object.entries(payload.routes).flatMap(([status, routeIds]) =>
              (routeIds ?? []).map(
                (routeId) => [routeId, Number(status) as Status] as const,
              ),
            ),
          ),
          shapes: payload.shapes
            ? {
                gtfsr: new Set(payload.shapes.gtfsr),
                tracker: new Set(payload.shapes.tracker),
                unplaced: new Set(payload.shapes.unplaced),
              }
            : NO_SHAPES,
        });
      } catch (error) {
        console.error("Unable to read sync payload.", error);
      } finally {
        inFlight.current = false;
      }
    };
    // ASK WHEN THE BATCH EXPIRES, not on a beat of our own. The server holds one batch for
    // SYNC.batchMs and every request inside that window gets the identical answer, so a fixed
    // interval can only quantise: an update ready at 15s was collected at 15-30s depending on where
    // the two cycles happened to sit. Scheduling against the batch's own age removes that. The same
    // arrangement the tram sweep uses, for the same reason.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      await load();
      if (cancelled) return;
      const age = builtAt.current == null ? null : Date.now() - builtAt.current;
      const wait =
        age == null
          ? WATCHDOG_MS
          : Math.max(250, SYNC.batchMs - age + MARGIN_MS);
      timer = setTimeout(() => void tick(), wait);
    };
    // So setOpenRoutes can bring the next poll forward instead of waiting out the window.
    refreshNow = () => {
      if (timer) clearTimeout(timer);
      void tick();
    };
    void tick();
    return () => {
      cancelled = true;
      refreshNow = null;
      if (timer) clearTimeout(timer);
    };
  }, []);

  return held;
}
