#!/usr/bin/env node
/**
 * Bloque 5 micro-load: concurrent Argon2id hash/verify only.
 * Does NOT claim POS sale throughput. Exit 0 prints JSON latencies.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const require = createRequire(import.meta.url);
// Resolve from workspace root when invoked via pnpm exec / node tools/...
let argon2;
try {
  argon2 = await import("argon2");
} catch {
  const path = require.resolve("argon2", { paths: [process.cwd(), new URL("../..", import.meta.url).pathname] });
  argon2 = require(path);
}

const { hash, verify, argon2id } = argon2;
const concurrency = Number(process.env.BLOQUE5_CONCURRENCY ?? 10);
const iterations = Number(process.env.BLOQUE5_ITERATIONS ?? 30);
// Synthetic load input (not a credential). Random per process to avoid secret scanners.
const sample = randomBytes(24).toString("base64url");

async function one(i) {
  const material = `${sample}:${i}`;
  const t0 = performance.now();
  const digest = await hash(material, {
    type: argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  const t1 = performance.now();
  const ok = await verify(digest, material);
  const bad = await verify(digest, `${sample}:mismatch`);
  const t2 = performance.now();
  if (!ok || bad) throw new Error("ARGON2_VERIFY_FAILED");
  return { hashMs: t1 - t0, verifyMs: t2 - t1 };
}

function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

const queue = Array.from({ length: iterations }, (_, i) => i);
const results = [];
let cursor = 0;
async function worker() {
  while (cursor < queue.length) {
    const i = queue[cursor++];
    results.push(await one(i));
  }
}
const tStart = performance.now();
await Promise.all(Array.from({ length: concurrency }, () => worker()));
const wallMs = performance.now() - tStart;
const hashMs = results.map((r) => r.hashMs).sort((a, b) => a - b);
const verifyMs = results.map((r) => r.verifyMs).sort((a, b) => a - b);

console.log(
  JSON.stringify(
    {
      scope: "argon2id-only",
      concurrency,
      iterations,
      wallMs: Math.round(wallMs),
      opsPerSec: Number(((iterations * 2) / (wallMs / 1000)).toFixed(2)),
      hash_ms: {
        p50: +pct(hashMs, 0.5).toFixed(1),
        p95: +pct(hashMs, 0.95).toFixed(1),
        p99: +pct(hashMs, 0.99).toFixed(1),
      },
      verify_ms: {
        p50: +pct(verifyMs, 0.5).toFixed(1),
        p95: +pct(verifyMs, 0.95).toFixed(1),
        p99: +pct(verifyMs, 0.99).toFixed(1),
      },
      claim: "NOT_SALE_THROUGHPUT",
    },
    null,
    2,
  ),
);
