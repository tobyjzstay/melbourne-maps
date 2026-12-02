import type { SyncResponse } from "@/types/sync";
import type { Status } from "../lib/status";
import React from "react";
import { SYNC } from "../constants";
import { tryFetch } from "../util";

/**
 * How long past a batch's expiry to ask. Covers the round trip and clock skew (the server's `at` is
 * compared against Date.now() here); landing on the boundary showed up as requests in pairs, the first
 * getting the batch it already had. Same value as the sweep's (see live-trams).
 */
const MARGIN_MS = 2_000;

/** With no batch to measure against (the first request, or a failed one), ask on the batch's own
 *  cadence. */
const WATCHDOG_MS = SYNC.batchMs;

/** Lookups, not lists: every consumer asks about one route id at a time. The collection identity is
 *  the signal that something moved. */
export type SyncState = {
  disruptions: Set<string>;
  /** The dot the server decided, for routes it has evidence for. An absent route falls back to the
   *  timetable; see SyncSections.routes. */
  routeStatus: Map<string, Status>;
  /** For the routes `setOpenRoutes` named; the per-variant dots' input. Empty until a row is
   *  expanded. */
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

// The routes a row is open on. Module-level like the tram sweep's `detailFleet`: the poll is a
// singleton and the expanded row is several levels away. Last writer wins; the filter panel opens one
// group at a time.
let openRoutes: string[] = [];
let refreshNow: (() => void) | null = null;

/** Called when a route row expands, beside the shapes fetch, so the dots for the variants about to
 *  appear ride the next sync response rather than a request of their own. */
export function setOpenRoutes(routeIds: string[]): void {
  const next = [...new Set(routeIds)].sort();
  if (next.join(",") === openRoutes.join(",")) return;
  openRoutes = next;
  // The row is on screen now; waiting out the rest of the batch window would show it undotted.
  refreshNow?.();
}

/**
 * The metadata the whole app shares, in one request. Call once and share through context; a second
 * caller would be a second poll.
 *
 * Stateless: each response is the whole picture, so a lost one costs nothing. Only one request is ever
 * in flight, so an older picture can't land last.
 */
export function useSync(): SyncState {
  const [held, setHeld] = React.useState<SyncState>(EMPTY);
  const inFlight = React.useRef(false);
  /** When the server built the batch we hold, so the next request is scheduled against its expiry. */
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
        // Replaced whole, never merged, so it can't drift from the server, including `shapes`, whose
        // absence is how a closed row stops contributing.
        setHeld({
          disruptions: new Set(payload.disruptions),
          // The wire groups route ids under a Status because it's compact; every reader wants the
          // reverse.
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
    // Ask when the batch expires, not on a beat of our own: every request inside the SYNC.batchMs
    // window gets the same answer, so a fixed interval collected an update ready at 15s at 15-30s. The
    // tram sweep does the same.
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
