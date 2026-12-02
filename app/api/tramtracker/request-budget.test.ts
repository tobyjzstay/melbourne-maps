import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { once, takeRequestBudget } from "./request-budget";

describe("takeRequestBudget", () => {
  test("refuses once a burst spends the bucket", () => {
    let granted = 0;
    for (let call = 0; call < 50; call++) if (takeRequestBudget()) granted++;
    assert.ok(granted >= 20 && granted <= 21, `granted ${granted}`);
    assert.equal(takeRequestBudget(), false);
  });
});

describe("once", () => {
  test("shares one build between concurrent callers", async () => {
    let builds = 0;
    const build = async () => {
      builds++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return builds;
    };
    const [first, second] = await Promise.all([
      once("k", build),
      once("k", build),
    ]);
    assert.equal(builds, 1);
    assert.equal(first, second);
  });

  test("builds again after the first settles", async () => {
    let builds = 0;
    await once("again", async () => ++builds);
    await once("again", async () => ++builds);
    assert.equal(builds, 2);
  });
});
