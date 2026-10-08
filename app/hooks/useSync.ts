import type { RoutesPatch, SyncResponse, SyncSections } from "@/types/sync";
import type { RouteId } from "@/generated/route-ids";
import React from "react";
import { tryFetch } from "../util";

// One beat for everything the app keeps current. Fast enough that the live route set tracks the
// vehicle poll; a tick that finds nothing new costs about sixty bytes (see /api/sync).
const POLL_MS = 15_000;

const EMPTY_ROUTES: SyncSections["routes"] = { gtfsr: [], tracker: [] };

type Held = {
  alerts: SyncSections["alerts"];
  routes: SyncSections["routes"];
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
  });
  // The cursors, as the server spells them. A ref because they are an input to the NEXT request
  // rather than anything rendered — in state they would re-render the tree on every tick.
  const since = React.useRef<Record<string, number>>({});
  const inFlight = React.useRef(false);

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
          `/api/sync?want=diff${cursor ? `&have=${encodeURIComponent(cursor)}` : ""}`,
        );
        if (cancelled || !response?.ok) return;
        const payload = (await response.json()) as SyncResponse;
        since.current = payload.since;
        const { sections } = payload;
        if (!sections.alerts && !sections.routes) return; // nothing moved
        setHeld((previous) => ({
          alerts:
            sections.alerts?.incrementality === "full"
              ? sections.alerts.data
              : previous.alerts,
          routes:
            sections.routes == null
              ? previous.routes
              : sections.routes.incrementality === "full"
                ? sections.routes.data
                : patchRoutes(previous.routes, sections.routes.patch),
        }));
      } catch (error) {
        console.error("Unable to read sync payload.", error);
      } finally {
        inFlight.current = false;
      }
    };
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  return held;
}
