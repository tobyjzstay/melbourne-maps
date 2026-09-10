import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  pickRepresentative,
  routeGroupKeys,
  routeIdBody,
  type RouteGroupInput,
} from "./route-group";

const route = (
  routeId: string,
  longName = "",
  shortName = "",
  feed = "3",
): RouteGroupInput => ({ routeId, feed, shortName, longName });

/** Which route_ids end up in the same group, as sorted groups. */
const grouping = (routes: RouteGroupInput[]) => {
  const byKey = new Map<string, string[]>();
  for (const [routeId, key] of routeGroupKeys(routes))
    (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(routeId);
  return [...byKey.values()]
    .map((group) => group.sort())
    .sort((a, b) => a[0].localeCompare(b[0]));
};

describe("routeIdBody", () => {
  test("strips the partition prefix", () => {
    assert.equal(routeIdBody("19-742-aus-1"), "742-aus-1");
    assert.equal(routeIdBody("67-G45-aus-1"), "G45-aus-1");
    assert.equal(routeIdBody("6-Ar1-vpt-1"), "Ar1-vpt-1");
  });

  test("takes only the first number, so the route's own digits survive", () => {
    assert.equal(routeIdBody("21-695-F-aus-1"), "695-F-aus-1");
  });

  test("leaves an id with no partition prefix alone", () => {
    assert.equal(routeIdBody("aus:vic:vic-01-ABY:"), null);
    assert.equal(routeIdBody("aus:vic:vic-02-ALM-R:"), null);
  });
});

describe("routeGroupKeys", () => {
  // The bug: bus 742 rendered as two separate routes because PTV wrote "Ringwood" on one contract
  // partition and "Ringwood Station" on the other three. Same buses, same road.
  test("742: groups partitions that disagree about the name", () => {
    const groups = grouping([
      route("19-742-aus-1", "Chadstone SC - Ringwood", "742"),
      route("21-742-aus-1", "Chadstone SC - Ringwood Station", "742"),
      route("22-742-aus-1", "Chadstone SC - Ringwood Station", "742"),
      route("29-742-aus-1", "Chadstone SC - Ringwood Station", "742"),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].length, 4);
  });

  test("G45/G52: the other two the name split", () => {
    assert.equal(
      grouping([
        route(
          "67-G45-aus-1",
          "Armstrong Creek - Waurn Ponds Shopping Centre",
          "45",
        ),
        route("69-G45-aus-1", "Armstrong Creek - Waurn Ponds SC", "45"),
      ]).length,
      1,
    );
    assert.equal(
      grouping([
        route("67-G52-aus-1", "Torquay and Jan Juc - Marshall Station", "52"),
        route("70-G52-aus-1", "Jan Juc (Torquay) - Marshall Station", "52"),
      ]).length,
      1,
    );
  });

  // Keying on the body ALONE would split these, which is why the two rules are unioned rather than
  // one replacing the other.
  test("411: keeps a pair joined only by their shared name", () => {
    const groups = grouping([
      route("60-411-aus-1", "Laverton Station - Footscray", "411"),
      route("60-4x1-aus-1", "Laverton Station - Footscray", "411"),
    ]);
    assert.deepEqual(groups, [["60-411-aus-1", "60-4x1-aus-1"]]);
  });

  test("BxW: keeps service-period reissues together", () => {
    const name = "Woomelang - Bendigo Via Wedderburn, Charlton, Birchip";
    const groups = grouping(
      ["3", "4", "5", "6"].map((n) => route(`6-BxW-vpt-${n}`, name)),
    );
    assert.equal(groups.length, 1);
    assert.equal(groups[0].length, 4);
  });

  test("L01: keeps grouping the partitions that already agreed", () => {
    const groups = grouping(
      ["64", "65", "66"].map((p) =>
        route(`${p}-L01-aus-1`, "Moe - Traralgon", "1"),
      ),
    );
    assert.equal(groups.length, 1);
  });

  // The reason long_name was in the key at all: regional towns reuse bare route numbers. They do not
  // collide, because a town route carries a lettered code — short_name "1" is 24 routes over 22 bodies.
  test("keeps different towns' route 1 apart", () => {
    const groups = grouping([
      route("6-Ar1-vpt-1", "Ararat West Via Brewster St, Lowe St", "1"),
      route("6-BNI-vpt-1", "Benalla West Via Benalla West", "1"),
      route("6-KY1-vpt-1", "Kyneton Station - Kyneton Town Centre", "1"),
      route("6-PT1-vpt-1", "Portland Via Portland", "1"),
    ]);
    assert.equal(groups.length, 4);
  });

  test("V/Line services sharing a corridor stay separate", () => {
    const groups = grouping([
      route(
        "aus:vic:vic-01-SER:",
        "Seymour - Melbourne Via Broadmeadows",
        "Seymour",
        "2",
      ),
      route(
        "aus:vic:vic-01-SNH:",
        "Shepparton - Melbourne Via Seymour",
        "Seymour",
        "2",
      ),
    ]);
    assert.equal(groups.length, 2);
  });

  test("never merges across feeds", () => {
    const groups = grouping([
      route("19-742-aus-1", "x", "742", "3"),
      route("19-742-aus-1", "x", "742", "701"),
    ]);
    // Same id twice under different feeds collapses in the output map, so assert on the keys instead.
    void groups;
    const keys = routeGroupKeys([
      route("19-742-aus-1", "x", "742", "3"),
      route("21-742-aus-1", "x", "742", "701"),
    ]);
    assert.notEqual(keys.get("19-742-aus-1"), keys.get("21-742-aus-1"));
  });

  // Two routes joined through a third: A and B share a name, B and C share a body.
  test("unions transitively", () => {
    const groups = grouping([
      route("60-100-aus-1", "Shared Name", "100"),
      route("60-1x0-aus-1", "Shared Name", "100"),
      route("77-1x0-aus-1", "A Different Name", "100"),
    ]);
    assert.equal(groups.length, 1, "all three are one route");
  });

  test("is independent of the order the routes arrive in", () => {
    const routes = [
      route("19-742-aus-1", "Chadstone SC - Ringwood", "742"),
      route("21-742-aus-1", "Chadstone SC - Ringwood Station", "742"),
      route("29-742-aus-1", "Chadstone SC - Ringwood Station", "742"),
    ];
    const forward = routeGroupKeys(routes);
    const backward = routeGroupKeys([...routes].reverse());
    for (const route of routes)
      assert.equal(forward.get(route.routeId), backward.get(route.routeId));
  });

  test("a route with no partition prefix still gets a key", () => {
    const keys = routeGroupKeys([
      route(
        "aus:vic:vic-01-ABY:",
        "Albury - Melbourne Via Seymour",
        "Albury",
        "2",
      ),
    ]);
    assert.ok(keys.get("aus:vic:vic-01-ABY:"));
  });
});

describe("pickRepresentative", () => {
  const name = (member: { long: string }) => member.long;

  // 742 is three ids saying "Ringwood Station" against one saying "Ringwood", and the group shows one
  // name now — first-seen picked the odd one out because 19- sorts first.
  test("742: takes the name most partitions agree on", () => {
    const members = [
      { id: "19-742", long: "Chadstone SC - Ringwood" },
      { id: "21-742", long: "Chadstone SC - Ringwood Station" },
      { id: "22-742", long: "Chadstone SC - Ringwood Station" },
      { id: "29-742", long: "Chadstone SC - Ringwood Station" },
    ];
    assert.equal(
      pickRepresentative(members, name).long,
      "Chadstone SC - Ringwood Station",
    );
  });

  test("breaks a tie on the fuller wording", () => {
    const members = [
      { id: "67-G45", long: "Armstrong Creek - Waurn Ponds SC" },
      { id: "69-G45", long: "Armstrong Creek - Waurn Ponds Shopping Centre" },
    ];
    assert.equal(
      pickRepresentative(members, name).long,
      "Armstrong Creek - Waurn Ponds Shopping Centre",
    );
  });

  test("leaves a single member alone", () => {
    const only = { id: "1", long: "Solo" };
    assert.equal(pickRepresentative([only], name), only);
  });

  test("is independent of order", () => {
    const members = [
      { id: "a", long: "Short" },
      { id: "b", long: "Longer name" },
      { id: "c", long: "Longer name" },
    ];
    assert.equal(
      pickRepresentative(members, name).long,
      pickRepresentative([...members].reverse(), name).long,
    );
  });
});
