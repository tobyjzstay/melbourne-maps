// The identity a route_id is grouped by. Victorian GTFS splits one service across operator/contract
// route_ids (bus 742 is 19-, 21-, 22- and 29-742-aus-1), which must collapse to one filter entry, selection
// and variant set.
//
// A route's group is the union of two keys, neither sufficient alone:
//
//  · The name (feed + short_name + long_name): the only link between 60-411-aus-1 and 60-4x1-aus-1 (both
//    "Laverton Station - Footscray") or 57-V83-aus-1 and 57-w35-aus-1.
//  · The route_id body (after the `<digits>-` prefix): catches partitions PTV names inconsistently, e.g.
//    742-aus-1 "Chadstone SC - Ringwood" vs "… Ringwood Station" (also G45, G52).
//
// The body alone would split six groups the name joins (the 6-BxW-vpt-3..6 service-period reissues). It is
// safe to union: of 1,059 route_ids with trips, 149 bodies are shared, and none covers two different routes;
// town routes carry lettered codes (short_name "1" spans 24 routes, 22 bodies).
//
// Known gap: 60-409-aus-1 and 60-4x9-aus-1 ("… Highpoint Shopping Centre" vs "… Highpoint SC") match by
// neither rule, so they still show twice.

/** The part of a route_id after its `<digits>-` partition prefix, or null when it has none. Only the
 *  `19-742-aus-1` family carries one; metro, V/Line, SRL, MAR and replacement buses use
 *  `aus:vic:vic-01-ABY:`, never split across contracts. */
export function routeIdBody(routeId: string): string | null {
  const match = /^\d+-(.+)$/.exec(routeId);
  return match ? match[1] : null;
}

export type RouteGroupInput = {
  feed: string;
  longName: string;
  routeId: string;
  shortName: string;
};

/** Also the group key a route falls back to when nothing unions it. */
const nameKey = (route: RouteGroupInput) =>
  `n\x1f${route.feed}\x1f${route.shortName}\x1f${route.longName}`;

/** Namespaced so it can never collide with a name key. */
const bodyKey = (route: RouteGroupInput) => {
  const body = routeIdBody(route.routeId);
  return body === null ? null : `b\x1f${route.feed}\x1f${body}`;
};

/**
 * route_id → its group key, for a whole set at once: two routes can be joined through a third. The
 * representative is the smallest key in the group, so the result is independent of input order.
 */
export function routeGroupKeys(
  routes: Iterable<RouteGroupInput>,
): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let root = key;
    while (parent.get(root) !== root) {
      parent.set(root, parent.get(parent.get(root)!)!);
      root = parent.get(root)!;
    }
    return root;
  };
  const seed = (key: string) => {
    if (!parent.has(key)) parent.set(key, key);
    return key;
  };
  // Smaller key wins, so the representative is stable whatever the iteration order.
  const union = (a: string, b: string) => {
    const rootA = find(seed(a));
    const rootB = find(seed(b));
    if (rootA === rootB) return;
    if (rootA < rootB) parent.set(rootB, rootA);
    else parent.set(rootA, rootB);
  };

  const list = [...routes];
  for (const route of list) {
    const name = seed(nameKey(route));
    const body = bodyKey(route);
    if (body !== null) union(name, body);
  }

  const out = new Map<string, string>();
  for (const route of list) out.set(route.routeId, find(nameKey(route)));
  return out;
}

/**
 * Which member a group's name comes from: the name most partitions agree on, longest first on a tie. For
 * 742, three ids say "Chadstone SC - Ringwood Station" against one "… Ringwood"; the fuller wording breaks a
 * genuine tie ("… Shopping Centre" over "… SC").
 */
export function pickRepresentative<T>(
  members: readonly T[],
  longNameOf: (member: T) => string,
): T {
  if (members.length < 2) return members[0];
  const votes = new Map<string, number>();
  for (const member of members) {
    const name = longNameOf(member);
    votes.set(name, (votes.get(name) ?? 0) + 1);
  }
  let best = members[0];
  for (const member of members) {
    const name = longNameOf(member);
    const bestName = longNameOf(best);
    const count = votes.get(name)!;
    const bestCount = votes.get(bestName)!;
    if (
      count > bestCount ||
      (count === bestCount && name.length > bestName.length)
    )
      best = member;
  }
  return best;
}
