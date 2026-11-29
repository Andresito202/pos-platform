#!/usr/bin/env node
/**
 * Lab handoff window helpers. Independent of commercial Install gates.
 * Default TTL is short (30m). Override with CAMACHO_SCM_LAB_HANDOFF_TTL_SECONDS.
 */

export const DEFAULT_LAB_HANDOFF_TTL_SECONDS = 30 * 60;
export const MAX_LAB_HANDOFF_TTL_SECONDS = 8 * 60 * 60;
export const MIN_LAB_HANDOFF_TTL_SECONDS = 5 * 60;

export function resolveLabHandoffTtlSeconds(env = process.env) {
  const raw = env.CAMACHO_SCM_LAB_HANDOFF_TTL_SECONDS;
  if (raw == null || raw === "") return DEFAULT_LAB_HANDOFF_TTL_SECONDS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_LAB_HANDOFF_TTL_SECONDS || n > MAX_LAB_HANDOFF_TTL_SECONDS) {
    throw new Error("SCM_LAB_HANDOFF_TTL_INVALID");
  }
  return n;
}

export function buildLabHandoffWindow(now = new Date(), ttlSeconds = DEFAULT_LAB_HANDOFF_TTL_SECONDS) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error("SCM_LAB_HANDOFF_NOW_INVALID");
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < MIN_LAB_HANDOFF_TTL_SECONDS) {
    throw new Error("SCM_LAB_HANDOFF_TTL_INVALID");
  }
  const notBefore = new Date(now.getTime() - 60_000);
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
  return {
    not_before: notBefore.toISOString(),
    expires_at: expiresAt.toISOString(),
  };
}

/**
 * Validate a handoff window object. Returns { ok:true } or { ok:false, code }.
 * Mirrors commercial preflight semantics without mutating commercial_ready.
 */
export function evaluateHandoffWindow(window, now = new Date()) {
  if (!window || typeof window !== "object" || Array.isArray(window)) {
    return { ok: false, code: "SCM_HANDOFF_WINDOW_MISSING" };
  }
  const { not_before: notBefore, expires_at: expiresAt } = window;
  if (typeof notBefore !== "string" || typeof expiresAt !== "string") {
    return { ok: false, code: "SCM_HANDOFF_WINDOW_INVALID" };
  }
  const start = Date.parse(notBefore);
  const end = Date.parse(expiresAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { ok: false, code: "SCM_HANDOFF_WINDOW_INVALID" };
  }
  const t = now.getTime();
  if (t < start || t > end) {
    return { ok: false, code: "SCM_HANDOFF_WINDOW_INVALID" };
  }
  return { ok: true, not_before: notBefore, expires_at: expiresAt };
}

export function assertHandoffWindowValid(window, now = new Date()) {
  const result = evaluateHandoffWindow(window, now);
  if (!result.ok) throw new Error(result.code);
  return result;
}

/** Decide whether remint should rewrite expired/missing provisions. */
export function decideLabProvisionRemint(existingWindow, now = new Date(), { force = false } = {}) {
  if (force) return { action: "remint", reason: "FORCE" };
  if (!existingWindow) return { action: "remint", reason: "MISSING" };
  const evalResult = evaluateHandoffWindow(existingWindow, now);
  if (evalResult.ok) {
    return {
      action: "keep",
      reason: "WINDOW_STILL_VALID",
      not_before: evalResult.not_before,
      expires_at: evalResult.expires_at,
    };
  }
  return { action: "remint", reason: evalResult.code };
}
