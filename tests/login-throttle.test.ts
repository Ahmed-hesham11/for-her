import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from "../lib/auth/login-throttle";

describe("login throttle", () => {
  test("blocks after 10 failures, per key, and expires after the window", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 9; i++) recordLoginFailure("01000000001", t0);
    assert.equal(isLoginBlocked("01000000001", t0), false);
    recordLoginFailure("01000000001", t0);
    assert.equal(isLoginBlocked("01000000001", t0), true);
    assert.equal(isLoginBlocked("01000000002", t0), false);
    assert.equal(isLoginBlocked("01000000001", t0 + 15 * 60 * 1000 + 1), false);
  });

  test("a successful login clears the counter", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < 10; i++) recordLoginFailure("01000000003", t0);
    assert.equal(isLoginBlocked("01000000003", t0), true);
    clearLoginFailures("01000000003");
    assert.equal(isLoginBlocked("01000000003", t0), false);
  });
});
