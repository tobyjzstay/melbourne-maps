import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { debugRoutesEnabled } from "./debug-access";

const env = process.env as Record<string, string | undefined>;
const saved = { node: env.NODE_ENV, flag: env.ENABLE_DEBUG_ROUTES };

describe("debugRoutesEnabled", () => {
  afterEach(() => {
    env.NODE_ENV = saved.node;
    env.ENABLE_DEBUG_ROUTES = saved.flag;
  });

  test("allows everything in development", () => {
    env.NODE_ENV = "development";
    delete env.ENABLE_DEBUG_ROUTES;
    assert.equal(debugRoutesEnabled(), true);
  });

  test("refuses in production without the flag", () => {
    env.NODE_ENV = "production";
    delete env.ENABLE_DEBUG_ROUTES;
    assert.equal(debugRoutesEnabled(), false);
  });

  test("allows production with ENABLE_DEBUG_ROUTES=1", () => {
    env.NODE_ENV = "production";
    env.ENABLE_DEBUG_ROUTES = "1";
    assert.equal(debugRoutesEnabled(), true);
  });
});
