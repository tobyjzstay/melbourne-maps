import type { RoutesPatch, SyncResponse, SyncSections } from "@/types/sync";
import type { RouteId } from "@/generated/route-ids";
import React from "react";
import { transit_realtime } from "gtfs-realtime-bindings";
import { SYNC } from "../constants";
import { tryFetch } from "../util";

const { Incrementality } = transit_realtime.FeedHeader;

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

const EMPTY_ROUTES: SyncSections["routes"] = { gtfsr: [], tracker: [] };

type Held = {
  alerts: SyncSections["alerts"];
  routes: SyncSections["routes"];
  trams: SyncSections["trams"];
};

/** Apply a route patch to what is held, keeping the sorted order the server sends. */
function patchRoutes(
  held: SyncSections["routes"],
  patch: RoutesPatch,
): SyncSections["routes"] {
  const apply = (current: RouteId[], change: RoutesPatch["gtfsr"]) => {
    const removed = new Set<string>(change.removed);
    return [
      ...current.filter((id) => !removed.has(id)),
      ...change.added,
    ].sort();
  };
  return {
    gtfsr: apply(held.gtfsr, patch.gtfsr),
    tracker: apply(held.tracker, patch.tracker),
  };
}

/**
 * The metadata the whole app shares, kept current in ONE request.
 *
 * Call once and share through context — every section has exactly one consumer tree, and a second
 * caller would be a second poll of the same thing.
 *
 * The client states its cursor and the server answers from that alone, so a lost response costs
 * nothing: the cursor is unchanged, and the next tick asks the identical question. That is also why
 * only ONE request is ever in flight — two overlapping ones can land out of order, and the older
 * answer would walk the cursor backwards and force a needless full re-send.
 */
export function useSync(): Held {
  const [held, setHeld] = React.useState<Held>({
    alerts: [],
    routes: EMPTY_ROUTES,
    trams: [],
  });
  // The cursors, as the server spells them. A ref because they are an input to the NEXT request
  // rather than anything rendered — in state they would re-render the tree on every tick.
  const since = React.useRef<Record<string, number>>({});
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
        const cursor = Object.entries(since.current)
          .map(([name, at]) => `${name}:${at}`)
          .join(",");
        const response = await tryFetch(
          `/api/sync?incrementality=${Incrementality.DIFFERENTIAL}${
            cursor ? `&have=${encodeURIComponent(cursor)}` : ""
          }`,
        );
        if (cancelled || !response?.ok) return;
        const payload = (await response.json()) as SyncResponse;
        since.current = payload.since;
        builtAt.current = payload.timestamp;
        const { sections } = payload;
        if (!sections.alerts && !sections.routes && !sections.trams) return; // nothing moved
        setHeld((previous) => ({
          alerts:
            sections.alerts?.incrementality === Incrementality.FULL_DATASET
              ? sections.alerts.data
              : previous.alerts,
          routes:
            sections.routes == null
              ? previous.routes
              : sections.routes.incrementality ===
                  Incrementality.FULL_DATASET
                ? sections.routes.data
                : patchRoutes(previous.routes, sections.routes.patch),
          // No patch shape: the section is small (1.7 KB for the whole fleet) and a tram's run
          // changes rarely enough that it is sent whole on the ticks it moves at all.
          trams:
            sections.trams?.incrementality === Incrementality.FULL_DATASET
              ? sections.trams.data
              : previous.trams,
        }));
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
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  return held;
}
