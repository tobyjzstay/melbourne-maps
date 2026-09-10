// The identity a route_id is grouped by — the answer to "are these the same real route?".
//
// Victorian GTFS splits one service across several operator/contract route_ids: bus 742 runs as
// 19-742-aus-1, 21-742-aus-1, 22-742-aus-1 and 29-742-aus-1, all the same buses on the same road. They
// have to collapse to one entry in the filter, one selection on the map and one set of variants, or the
// route appears several times over.
//
// TWO statements of identity, and neither is sufficient alone — so a route's group is the union of both.
//
//  · THE NAME (feed + short_name + long_name), which is what this used to key on by itself. It catches
//    partitions PTV names consistently, and it is the only thing that connects 60-411-aus-1 to
//    60-4x1-aus-1 (both "Laverton Station - Footscray", 205 and 184 trips) or 57-V83-aus-1 to
//    57-w35-aus-1 (both "Drouin North") — pairs whose ids have nothing structural in common.
//
//  · THE ROUTE_ID BODY, everything after the leading `<digits>-` partition prefix. It catches the
//    partitions PTV names INCONSISTENTLY, which the name alone cannot. Three services network-wide are
//    split by nothing more than a wording difference:
//
//      742-aus-1  "Chadstone SC - Ringwood"                       vs "Chadstone SC - Ringwood Station"
//      G45-aus-1  "Armstrong Creek - Waurn Ponds Shopping Centre"  vs "… Waurn Ponds SC"
//      G52-aus-1  "Torquay and Jan Juc - Marshall Station"         vs "Jan Juc (Torquay) - Marshall Station"
//
// Unioning rather than replacing matters: keying on the body alone looks tidier but SPLITS six groups the
// name had correctly joined, among them the four service-period reissues of 6-BxW-vpt-3..6 ("Woomelang -
// Bendigo Via Wedderburn, Charlton, Birchip"), whose bodies differ by the trailing period number. A union
// can only ever merge more, never less.
//
// The body is safe to union on, which is the part worth checking, because the long name was in the key
// for a reason: regional towns reuse bare route numbers and merging on the number alone would join
// unrelated services. Measured over the 1,059 route_ids that have any trips, 149 bodies are shared by two
// or more ids, 146 of those already agree on their name, 3 are the rows above, and ZERO cases exist of
// one body covering two genuinely different routes. Town routes do not collide because they carry
// lettered codes: short_name "1" spreads over 24 routes and 22 distinct bodies (6-Ar1-vpt-1 Ararat,
// 6-BNI-vpt-1 Benalla, 6-KY1-vpt-1 Kyneton …).
//
// Known gap: 60-409-aus-1 and 60-4x9-aus-1 ("Yarraville - Highpoint Shopping Centre" and "… Highpoint
// SC") are one route by neither rule — different body AND different name — so they still show twice.
// Their siblings 411/4x1 merge only because PTV happened to name those two the same.

/** The part of a route_id after its `<digits>-` partition prefix, or null when it has none.
 *
 *  Only the `19-742-aus-1` family carries one. Metro, V/Line, SRL, MAR and replacement buses use
 *  `aus:vic:vic-01-ABY:`, which has no partition prefix to strip and is not split across contracts. */
export function routeIdBody(routeId: string): string | null {
  const match = /^\d+-(.+)$/.exec(routeId);
  return match ? match[1] : null;
}

/** What the grouping needs to know about a route. */
export type RouteGroupInput = {
  routeId: string;
  feed: string;
  shortName: string;
  longName: string;
};

/** The name half of the key, and the group key a route falls back to when nothing unions it. */
const nameKey = (route: RouteGroupInput) =>
  `n\x1f${route.feed}\x1f${route.shortName}\x1f${route.longName}`;

/** The body half, namespaced so it can never collide with a name key. */
const bodyKey = (route: RouteGroupInput) => {
  const body = routeIdBody(route.routeId);
  return body === null ? null : `b\x1f${route.feed}\x1f${body}`;
};

/**
 * route_id → its group key, for a whole set of routes at once.
 *
 * Needs the set rather than one route because the answer is a union: two routes can be joined through a
 * third. The representative is the lexicographically smallest key in the group, so the result depends
 * only on the set's contents and not on the order they arrive in.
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
 * Which member of a group its name should come from: the name the most partitions agree on, longest
 * first to break a tie.
 *
 * Only matters for the three groups whose partitions disagree, and it matters there because the group
 * shows ONE name now where it used to show both. Bus 742 is 19-742 "Chadstone SC - Ringwood" against
 * three ids saying "Chadstone SC - Ringwood Station", and first-seen picked the odd one out — the
 * majority is both more common and, since the terminus is a station, more accurate. Longest breaks a
 * genuine tie because the fuller wording is the more useful of two ("… Shopping Centre" over "… SC").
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
