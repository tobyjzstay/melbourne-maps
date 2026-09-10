import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RouteType } from "@/types/gtfs";
import { getFleet } from "./fleet";

// RouteType.Rail is the V/Line regional feed (metro is UrbanRail).
const vline = (id: string) => getFleet(RouteType.Rail, id);

describe("getFleet: V/Line regional", () => {
  // The feed identifies a loco-hauled service by its LOCOMOTIVE — Swan Hill services were observed live
  // as "N458" and "N460" — not by the N carriage set. Set numbers (N1, N3-N6, N8-N14, N16-N19) never
  // appear in it, so matching those instead would match nothing at all.
  test("N class: the whole class N451-N475 is recognised", () => {
    for (const number of [451, 452, 458, 459, 460, 461, 469, 470, 475]) {
      const fleet = vline(`N${number}`);
      assert.equal(fleet?.label, "N", `N${number}`);
    }
  });

  test("N class: nothing outside N451-N475", () => {
    for (const id of ["N450", "N476", "N480", "N44", "N4510"])
      assert.equal(vline(id), null, id);
    // The bare form has the same bounds.
    for (const id of ["450", "476", "480", "44", "4510"])
      assert.equal(vline(id), null, id);
  });

  // The prefix is optional, like the S on a Sprinter and the V on a VLocity — so a bare number finds the
  // loco, and getFleetRoster (which enumerates the regional fleet with plain digits) picks the class up
  // at all. With it required, a class search for "n" returned nothing.
  test("N class is found by its bare number too", () => {
    for (const number of [451, 458, 460, 475]) {
      const fleet = vline(String(number));
      assert.equal(fleet?.label, "N", `${number}`);
      assert.deepEqual(
        fleet?.ids,
        [{ id: `N${number}`, unit: "" }],
        `${number}`,
      );
    }
  });

  // The bug this file was written for: the N entry was pasted in above the Sprinter one carrying the
  // Sprinter's own regex, so every Sprinter came back labelled "N".
  test("Sprinters are still Sprinters, not N", () => {
    for (const id of ["7001", "S7001", "7015", "7022"]) {
      const fleet = vline(id);
      assert.equal(fleet?.label, "S", id);
      assert.equal(fleet?.name, "Sprinter", id);
    }
  });

  test("Sprinter range stops at 7022", () => {
    assert.equal(vline("7000"), null);
    assert.equal(vline("7023"), null);
  });

  // The display id takes its letter from the matched class. It used to be inferred from `fleet.name`,
  // which only told Sprinter from everything-else — so an N class loco rendered as "V458".
  test("the display id carries the matched class's letter", () => {
    assert.deepEqual(vline("N458")?.ids, [{ id: "N458", unit: "" }]);
    assert.deepEqual(vline("7015")?.ids, [{ id: "S7015", unit: "" }]);
    assert.deepEqual(vline("V1201")?.ids, [{ id: "V1201", unit: "" }]);
    // A bare or lower-case number still renders canonically.
    assert.deepEqual(vline("1201")?.ids, [{ id: "V1201", unit: "" }]);
    assert.deepEqual(vline("n458")?.ids, [{ id: "N458", unit: "" }]);
  });

  // The wheelchair space, accessible toilet and ramp all sit in the BZN carriage, and only some N sets
  // carry one (VN10 and VN14 do; VN12 and VN17 don't). Matching the LOCOMOTIVE says nothing about the
  // consist behind it, so the claim can't be earned per service.
  test("N class does not claim accessibility, but is air-conditioned", () => {
    const fleet = vline("N458");
    assert.equal(fleet?.accessible, undefined);
    assert.equal(fleet?.airConditioned, true);
  });

  // 7006 is V/Line's accessible prototype and the only Sprinter with an allocated wheelchair space.
  test("Sprinter 7006 is accessible", () => {
    for (const id of ["7006", "S7006", "s7006"]) {
      const fleet = vline(id);
      assert.equal(fleet?.accessible, true, id);
      assert.equal(fleet?.label, "S", id);
      assert.equal(fleet?.name, "Sprinter", id);
      assert.deepEqual(fleet?.ids, [{ id: "S7006", unit: "" }], id);
    }
  });

  test("every other Sprinter is not", () => {
    for (const number of [7001, 7005, 7007, 7015, 7022]) {
      const fleet = vline(String(number));
      assert.equal(fleet?.label, "S", `${number}`);
      assert.equal(fleet?.accessible, undefined, `${number}`);
      assert.equal(fleet?.airConditioned, true, `${number}`);
    }
  });

  // The 7006 entry is a separate object, so a stray mutation of it must not reach the shared base.
  test("7006's accessibility does not leak into the rest of the class", () => {
    assert.equal(vline("7006")?.accessible, true);
    assert.equal(vline("7005")?.accessible, undefined);
    assert.equal(vline("7006")?.accessible, true);
  });

  test("VLocity sets are unaffected", () => {
    // Live examples from the feed.
    for (const id of ["V1194", "V1295", "V2206", "V2129", "V1268"])
      assert.equal(vline(id)?.name, "VLocity", id);
  });
});
