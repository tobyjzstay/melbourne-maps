import React from "react";
import { Disruption } from "@/types/disruptions";
import { tryFetch } from "../util";

/**
 * Disruptions, in the two shapes the app actually asks for them.
 *
 *  · WHICH ROUTES HAVE ONE — a Set of route ids from /api/sync, for the badge on a filter row and the
 *    hatch on a selected line. Active only; see SyncSections.disruptions.
 *  · WHAT THEY SAY — fetched per selection from /api/disruptions when a panel opens.
 *
 * It used to be one thing: the whole 211 KB of alert text on everyone's sync poll, indexed on the
 * client by route, stop and route type. Two of those three indexes answered a boolean and the third
 * had no readers at all.
 */

/** Route ids with an ACTIVE disruption. Provided from the sync poll — see useSync. */
export const DisruptedRoutesContext = React.createContext<Set<string>>(
  new Set(),
);

/** Shared empty list so undisrupted selections all get the same reference. */
export const NO_DISRUPTIONS: Disruption[] = [];

/**
 * The disruptions informing one selection — route, stops, or both.
 *
 * `stopIds` should include a platform's `parent_station` as well as its own id: rail alerts name the
 * parent station (location_type=1), not the platform. Only the caller knows which stops its selection
 * stands for, which is why this does not try to work it out.
 *
 * Keyed by the request itself, so a stale answer can never be read against a new selection — the same
 * guard the departure and run hooks use. A changed key renders the empty list until the fetch lands,
 * rather than briefly showing the previous selection's alerts.
 */
export function useSelectionDisruptions(
  routeId: string | null | undefined,
  stopIds: (string | undefined)[],
): Disruption[] {
  // Deduped and sorted, so the same stops arriving in a different order are the same request — the
  // callers build these lists inline (a platform plus its parent station), so the array identity
  // changes every render while the question does not. The KEY is what everything below depends on.
  const stops = [...new Set(stopIds.filter((id): id is string => !!id))].sort();
  const key =
    routeId || stops.length ? `${routeId ?? ""}|${stops.join(",")}` : "";
  const [state, setState] = React.useState<{
    disruptions: Disruption[];
    key: string;
  }>({ key: "", disruptions: NO_DISRUPTIONS });

  React.useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const load = async () => {
      const query = new URLSearchParams();
      if (routeId) query.set("route_id", routeId);
      if (stops.length) query.set("stop_ids", stops.join(","));
      const response = await tryFetch(`/api/disruptions?${query}`);
      if (cancelled || !response?.ok) return;
      const payload = (await response.json()) as { disruptions?: Disruption[] };
      if (cancelled) return;
      const disruptions = payload.disruptions ?? [];
      setState({ key, disruptions: disruptions.length ? disruptions : NO_DISRUPTIONS });
    };
    void load().catch(() => {
      if (!cancelled) setState({ key, disruptions: NO_DISRUPTIONS });
    });
    return () => {
      cancelled = true;
    };
    // `key` encodes the route and the stops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return state.key === key ? state.disruptions : NO_DISRUPTIONS;
}
