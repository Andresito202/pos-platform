#!/usr/bin/env node
/**
 * Resolves transitive tools/operators references for SCM lab certification
 * entrypoints. Detects scripts that are referenced but absent on disk.
 * Does not execute ACL mutations or commercial Install.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SCM_LAB_OPERATOR_ENTRYPOINTS = Object.freeze([
  "windows-scm-lab-certify.ps1",
  "windows-scm-lab-provision.ps1",
  "windows-scm-lab-gate.ps1",
  "windows-scm-physical-one-shot.ps1",
  "windows-scm-physical-evidence.ps1",
  "windows-scm-five-stage.ps1",
  "windows-scm-isolated-runtime.ps1",
  "windows-scm-isolated-runtime.mjs",
  "windows-scm-lab-dependency-acl.ps1",
  "windows-scm-lab-binding.ps1",
  "windows-scm-manifest-pair.mjs",
  "windows-scm-junction-acl.ps1",
  "windows-channel-receiver.mts",
  "windows-login-deployment-preflight.ps1",
  "scm-lab-remint-provisions.mjs",
  "scm-lab-provision-preflight.mjs",
  "scm-lab-certify-report.mjs",
  "scm-lab-path-policy.mjs",
  "scm-lab-handoff-window.mjs",
]);

const OPERATOR_FILE = /^[A-Za-z0-9._-]+\.(?:ps1|mjs|mts|ts|js|cs)$/;
const REF_PATTERNS = [
  /Join-Path\s+\$PSScriptRoot\s+'([^']+)'/g,
  /Join-Path\s+\$PSScriptRoot\s+"([^"]+)"/g,
  /from\s+['"]\.\/([^'"]+)['"]/g,
  /import\(\s*['"]\.\/([^'"]+)['"]\s*\)/g,
  /tools[/\\]operators[/\\]([A-Za-z0-9._-]+)/g,
  /['"]([A-Za-z0-9._-]+\.(?:ps1|mjs|mts|ts|js|cs))['"]/g,
];

function isOperatorLocalName(name) {
  if (!OPERATOR_FILE.test(name)) return false;
  return (
    name.startsWith("windows-") ||
    name.startsWith("scm-") ||
    name.startsWith("ci-windows") ||
    name.startsWith("write-scm-") ||
    name.startsWith("read-scm-") ||
    name.startsWith("nsis-") ||
    name.startsWith("assert-") ||
    name.startsWith("resolve-")
  );
}

export function extractOperatorReferences(sourceText) {
  const found = new Set();
  for (const pattern of REF_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(sourceText)) !== null) {
      const raw = match[1];
      if (!raw) continue;
      const name = basename(raw.replaceAll("\\", "/"));
      if (isOperatorLocalName(name)) found.add(name);
    }
  }
  return [...found].sort();
}

export function resolveOperatorClosure(operatorsDir, entrypoints = SCM_LAB_OPERATOR_ENTRYPOINTS) {
  const dir = resolve(operatorsDir);
  const present = new Set(
    existsSync(dir) ? readdirSync(dir).filter((name) => isOperatorLocalName(name)) : [],
  );
  const queue = [...entrypoints];
  const seen = new Set();
  const missing = new Set();
  const graph = Object.create(null);

  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const path = join(dir, name);
    if (!present.has(name) || !existsSync(path)) {
      missing.add(name);
      graph[name] = [];
      continue;
    }
    const refs = extractOperatorReferences(readFileSync(path, "utf8"));
    graph[name] = refs;
    for (const ref of refs) {
      if (!seen.has(ref)) queue.push(ref);
    }
  }

  return Object.freeze({
    operatorsDir: dir,
    entrypoints: [...entrypoints],
    closure: [...seen].sort(),
    missing: [...missing].sort(),
    graph,
  });
}

export function assertOperatorClosureComplete(operatorsDir, entrypoints = SCM_LAB_OPERATOR_ENTRYPOINTS) {
  const result = resolveOperatorClosure(operatorsDir, entrypoints);
  if (result.missing.length) {
    throw new Error(`SCM_OPERATOR_SCRIPT_MISSING:${result.missing.join(",")}`);
  }
  if (!result.closure.includes("windows-scm-junction-acl.ps1")) {
    throw new Error("SCM_OPERATOR_JUNCTION_HELPER_NOT_IN_CLOSURE");
  }
  return result;
}

const self = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? resolve(process.argv[1]) : "";
if (invoked === self || (process.platform === "win32" && invoked.toLowerCase() === self.toLowerCase())) {
  try {
    const dir = join(resolve(self), "..");
    const result = assertOperatorClosureComplete(dir);
    console.log(JSON.stringify({
      result: "SCM_OPERATOR_CLOSURE_COMPLETE",
      count: result.closure.length,
      commercial_ready: false,
      commercial_gate: "SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN",
    }));
  } catch (err) {
    console.error(err instanceof Error ? err.message : "SCM_OPERATOR_CLOSURE_REJECTED");
    process.exitCode = 2;
  }
}
