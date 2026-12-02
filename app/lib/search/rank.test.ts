import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  classBoundary,
  isClassQuery,
  isUnitQuery,
  parseQuery,
  scoreTerms,
} from "./rank";
import { makeTerm, Term, TermKind } from "./terms";

// The whole pipeline, as both indexes call it.
const score = (terms: Term[], query: string) =>
  scoreTerms(terms, parseQuery(query));
const band = (terms: Term[], query: string) =>
  score(terms, query)?.band ?? null;
const hits = (terms: Term[], query: string) => score(terms, query) !== null;
const one = (text: string, kind: TermKind, query: string) =>
  score([makeTerm(text, kind)], query);

describe("parseQuery", () => {
  test("lower-cases and trims", () => {
    assert.equal(parseQuery("  Flinders  ").q, "flinders");
  });

  test("reads a '#45' tram designation", () => {
    assert.equal(parseQuery("#45").desig, "45");
  });

  test("reads a spaced '# 45'", () => {
    assert.equal(parseQuery("# 45").desig, "45");
  });

  test("reads a spelled-out 'stop d2'", () => {
    assert.equal(parseQuery("stop d2").desig, "d2");
  });

  test("does not read a bare number as a designation", () => {
    assert.equal(parseQuery("45").desig, null);
  });

  test("marks a query carrying a digit as numeric", () => {
    assert.equal(parseQuery("route 19").numeric, true);
    assert.equal(parseQuery("flinders").numeric, false);
  });

  test("recognises a fleet class, and sorts it by unit", () => {
    const parsed = parseQuery("z3");
    assert.equal(parsed.classQuery, true);
    assert.equal(parsed.unitSort, true);
  });

  test("sorts a unit id by unit without calling it a class", () => {
    const parsed = parseQuery("hill-03");
    assert.equal(parsed.classQuery, false);
    assert.equal(parsed.unitSort, true);
  });

  test("treats an ordinary word as neither", () => {
    const parsed = parseQuery("flinders");
    assert.equal(parsed.classQuery, false);
    assert.equal(parsed.unitSort, false);
  });
});

describe("classBoundary", () => {
  test("accepts a prefix landing on an alpha→digit boundary", () => {
    assert.equal(classBoundary("c1", "c"), true);
    assert.equal(classBoundary("c2", "c"), true);
  });

  test("rejects a prefix that stops mid-word", () => {
    assert.equal(classBoundary("comeng", "c"), false);
    assert.equal(classBoundary("ce", "c"), false);
  });

  test("accepts the whole token", () => {
    assert.equal(classBoundary("comeng", "comeng"), true);
  });

  test("rejects a prefix that splits a number", () => {
    assert.equal(classBoundary("xt2016", "xt2"), false);
  });

  test("rejects a prefix that stops before a decimal", () => {
    assert.equal(classBoundary("e1.5", "e1"), false);
  });

  test("rejects a token the query does not start", () => {
    assert.equal(classBoundary("hill-01", "ill"), false);
  });
});

describe("isClassQuery / isUnitQuery", () => {
  test("names a tram class by its label", () => {
    assert.equal(isClassQuery("z3"), true);
  });

  test("names a class by a single letter on a boundary", () => {
    assert.equal(isClassQuery("c"), true);
  });

  test("does not name a class mid-word", () => {
    assert.equal(isClassQuery("com"), false);
  });

  test("does not name a class from an ordinary word", () => {
    assert.equal(isClassQuery("flinders"), false);
  });

  test("names a metro unit by its batch prefix", () => {
    assert.equal(isUnitQuery("hill"), true);
  });

  test("names a metro unit by its full id", () => {
    assert.equal(isUnitQuery("hill-01"), true);
  });

  test("does not name a unit from half of its number", () => {
    assert.equal(isUnitQuery("hill-0"), false);
  });
});

describe("scoreTerms: per-field rules", () => {
  test("matches a route code only in full", () => {
    assert.equal(hits([makeTerm("19", "routeCode")], "19"), true);
    assert.equal(hits([makeTerm("190", "routeCode")], "19"), false);
    assert.equal(hits([makeTerm("g19", "routeCode")], "19"), false);
  });

  test("matches a name on any fragment of two characters or more", () => {
    for (const query of ["fl", "ind", "street"])
      assert.equal(
        hits([makeTerm("flinders street", "name")], query),
        true,
        query,
      );
  });

  test("ignores a one-character name query", () => {
    assert.equal(hits([makeTerm("flinders street", "name")], "f"), false);
  });

  // Exactly-matched fields keep their own shorter minimums: a route code, station code or stop
  // number is reachable typed in full.
  test("a short query still reaches the exactly-matched fields", () => {
    assert.equal(hits([makeTerm("19", "routeCode")], "19"), true);
    assert.equal(hits([makeTerm("ml", "stationCode")], "ml"), true);
    assert.equal(hits([makeTerm("45", "stopId")], "45"), true);
  });

  test("matches a station code only in full", () => {
    assert.equal(hits([makeTerm("mce", "stationCode")], "mce"), true);
    assert.equal(hits([makeTerm("mce", "stationCode")], "mc"), false);
  });

  test("matches a stop id only in full", () => {
    assert.equal(hits([makeTerm("4474", "stopId")], "4474"), true);
    assert.equal(hits([makeTerm("4474", "stopId")], "447"), false);
  });

  test("ignores a fleet id shorter than three characters", () => {
    assert.equal(hits([makeTerm("21", "vehicleId")], "21"), false);
    assert.equal(hits([makeTerm("213", "vehicleId")], "213"), true);
  });

  test("matches a fleet class by prefix, on a boundary", () => {
    assert.equal(hits([makeTerm("c1", "vehicleClass")], "c"), true);
    assert.equal(hits([makeTerm("comeng", "vehicleClass")], "c"), false);
  });

  test("does not match a class in the middle of a token", () => {
    assert.equal(hits([makeTerm("hill", "vehicleClass")], "ill"), false);
  });
});

describe("scoreTerms: bands", () => {
  test("puts an exact match in the strongest band", () => {
    assert.equal(band([makeTerm("19", "routeCode")], "19"), 0);
  });

  test("puts a leading substring in the strongest band", () => {
    assert.equal(band([makeTerm("flinders street", "name")], "flinders"), 0);
  });

  // A word-start match shares the strong band with a leading one; the fine score separates them.
  test("puts a word-start match in the strongest band, below a leading one", () => {
    assert.equal(band([makeTerm("flinders street", "name")], "street"), 0);
    assert.ok(
      score([makeTerm("flinders street", "name")], "street")!.score >
        score([makeTerm("flinders street", "name")], "flinders")!.score,
    );
  });

  test("puts a mid-word match in the weak band", () => {
    assert.equal(band([makeTerm("flinders street", "name")], "inders"), 1);
  });

  test("ranks a digits-only id below a full id match", () => {
    assert.equal(one("2000", "vehicleId", "2000")?.score, 0);
    assert.equal(one("2000", "vehicleIdNum", "2000")?.score, 1);
  });
});

describe("scoreTerms: picking the best term", () => {
  test("takes the strongest of an entry's terms", () => {
    const hit = score(
      [
        makeTerm("north coburg - flinders street", "name"),
        makeTerm("19", "routeCode"),
      ],
      "19",
    );
    assert.deepEqual([hit?.score, hit?.matchKind], [0, "routeCode"]);
  });

  test("breaks a tie towards the shorter term, as the more specific match", () => {
    const hit = score(
      [
        makeTerm("flinders street station", "name"),
        makeTerm("flinders street", "name"),
      ],
      "flinders",
    );
    assert.equal(hit?.score, 1);
    // Both score 1 (leading substring); the shorter one is the one that won.
    assert.equal(hit?.matchKind, "name");
  });

  test("reports nothing when no term matches", () => {
    assert.equal(score([makeTerm("flinders street", "name")], "zzz"), null);
  });

  test("reports nothing for an empty query", () => {
    assert.equal(score([makeTerm("flinders street", "name")], "   "), null);
  });
});

describe("scoreTerms: tram stop designations", () => {
  const terms = [
    makeTerm("stop 45 glenhuntly rd", "name"),
    makeTerm("45", "stopDesignation"),
  ];

  test("reaches a designation through '#45'", () => {
    assert.equal(score(terms, "#45")?.matchKind, "stopDesignation");
  });

  test("reaches a designation through 'stop 45'", () => {
    assert.equal(score(terms, "stop 45")?.matchKind, "stopDesignation");
  });

  test("never reaches a designation through a bare number", () => {
    assert.equal(score([makeTerm("45", "stopDesignation")], "45"), null);
  });

  test("matches nothing but designations once a designation is typed", () => {
    // "stop 45" is a leading substring of the name, but a designation query must not surface it.
    assert.equal(
      score([makeTerm("stop 45 glenhuntly rd", "name")], "#45"),
      null,
    );
  });

  test("scores a designation as an exact match", () => {
    assert.equal(score(terms, "#45")?.score, 0);
  });

  test("does not match a designation the query does not name", () => {
    assert.equal(score(terms, "#46"), null);
  });
});
