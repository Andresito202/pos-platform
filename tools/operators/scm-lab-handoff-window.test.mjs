import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertHandoffWindowValid,
  buildLabHandoffWindow,
  decideLabProvisionRemint,
  DEFAULT_LAB_HANDOFF_TTL_SECONDS,
  evaluateHandoffWindow,
  resolveLabHandoffTtlSeconds,
} from "./scm-lab-handoff-window.mjs";

describe("SCM lab handoff window", () => {
  it("builds a live window around now with default TTL", () => {
    const now = new Date("2026-11-29T21:00:00.000Z");
    const window = buildLabHandoffWindow(now);
    assert.equal(window.not_before, "2026-11-29T20:59:00.000Z");
    assert.equal(
      window.expires_at,
      new Date(now.getTime() + DEFAULT_LAB_HANDOFF_TTL_SECONDS * 1000).toISOString(),
    );
    assert.deepEqual(evaluateHandoffWindow(window, now), {
      ok: true,
      not_before: window.not_before,
      expires_at: window.expires_at,
    });
  });

  it("rejects expired, future, inverted and missing windows", () => {
    const now = new Date("2026-11-29T21:00:00.000Z");
    assert.equal(evaluateHandoffWindow({
      not_before: "2026-11-03T19:00:00.000Z",
      expires_at: "2026-11-03T20:11:15.465Z",
    }, now).code, "SCM_HANDOFF_WINDOW_INVALID");
    assert.equal(evaluateHandoffWindow({
      not_before: "2026-11-29T22:00:00.000Z",
      expires_at: "2026-11-29T23:00:00.000Z",
    }, now).code, "SCM_HANDOFF_WINDOW_INVALID");
    assert.equal(evaluateHandoffWindow({
      not_before: "2026-11-29T22:00:00.000Z",
      expires_at: "2026-11-29T21:00:00.000Z",
    }, now).code, "SCM_HANDOFF_WINDOW_INVALID");
    assert.equal(evaluateHandoffWindow(null, now).code, "SCM_HANDOFF_WINDOW_MISSING");
    assert.throws(() => assertHandoffWindowValid({
      not_before: "2026-11-03T19:00:00.000Z",
      expires_at: "2026-11-03T20:11:15.465Z",
    }, now), /SCM_HANDOFF_WINDOW_INVALID/);
  });

  it("remints expired LOCAL-04 windows and keeps live ones", () => {
    const now = new Date("2026-11-29T21:00:00.000Z");
    assert.deepEqual(
      decideLabProvisionRemint({
        not_before: "2026-11-03T19:00:00.000Z",
        expires_at: "2026-11-03T20:11:15.465Z",
      }, now),
      { action: "remint", reason: "SCM_HANDOFF_WINDOW_INVALID" },
    );
    assert.deepEqual(decideLabProvisionRemint(null, now), { action: "remint", reason: "MISSING" });
    const live = buildLabHandoffWindow(now);
    assert.equal(decideLabProvisionRemint(live, now).action, "keep");
    assert.equal(decideLabProvisionRemint(live, now, { force: true }).action, "remint");
  });

  it("bounds CAMACHO_SCM_LAB_HANDOFF_TTL_SECONDS", () => {
    assert.equal(resolveLabHandoffTtlSeconds({}), DEFAULT_LAB_HANDOFF_TTL_SECONDS);
    assert.equal(resolveLabHandoffTtlSeconds({ CAMACHO_SCM_LAB_HANDOFF_TTL_SECONDS: "3600" }), 3600);
    assert.throws(() => resolveLabHandoffTtlSeconds({ CAMACHO_SCM_LAB_HANDOFF_TTL_SECONDS: "60" }), /SCM_LAB_HANDOFF_TTL_INVALID/);
    assert.throws(() => resolveLabHandoffTtlSeconds({ CAMACHO_SCM_LAB_HANDOFF_TTL_SECONDS: "99999" }), /SCM_LAB_HANDOFF_TTL_INVALID/);
  });
});
