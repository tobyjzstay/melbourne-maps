import React from "react";
import { Disruption } from "@/types/disruptions";
import { tryFetch } from "../util";

/**
 * Disruptions, in the two shapes the app asks for:
 *
 *  · Which routes have one: a Set of route ids from /api/sync, for a filter row's badge and a
 *    selected line's hatch. Active only; see SyncSections.disruptions.
 *  · What they say: fetched per selection from /api/disruptions when a panel opens.
 */

/** Route ids with an active disruption, provided from the sync poll (see useSync). */
export const DisruptedRoutesContext = React.createContext<Set<string>>(
  new Set(),
);

/** Shared so undisrupted selections all get the same reference. */
export const NO_DISRUPTIONS: Disruption[] = [];

/**
 * `stopIds` should include a platform's `parent_station`: rail alerts name the parent station
 * (location_type=1), not the platform.
 *
 * Keyed by the request, so a stale answer is never read against a new selection: a changed key
 * renders the empty list until the fetch lands rather than the previous selection's alerts.
 */
export function useSelectionDisruptions(
  routeId: string | null | undefined,
  stopIds: (string | undefined)[],
): Disruption[] {
  // Deduped and sorted, so the same stops in a different order are the same request. Callers build
  // these lists inline, so the array identity changes every render; everything below keys on `key`.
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
