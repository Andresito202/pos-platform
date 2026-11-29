#!/usr/bin/env node
/**
 * Aggregates lab certification evidence metadata. Never prints private key material.
 * Always records commercial_ready=false and the commercial gate as ACTIVE.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCM_LAB_COMMERCIAL_GATE } from "./scm-lab-path-policy.mjs";

const shaFile = (file) => {
  if (!existsSync(file)) return null;
  return createHash("sha256").update(readFileSync(file)).digest("hex");
};

export function buildLabCertifyReport(labRoot, headCommit, now = new Date()) {
  const desktop = join(labRoot, "desktop", "desktop-provision.json");
  const service = join(labRoot, "service", "service-provision.json");
  const adapter = join(labRoot, "service", "camacho_windows_pipe.node");
  const physical = join(labRoot, "results", "service-physical.json");
  let window = null;
  if (existsSync(desktop)) {
    try {
      const p = JSON.parse(readFileSync(desktop, "utf8"));
      window = {
        not_before: p?.handoff?.not_before ?? null,
        expires_at: p?.handoff?.expires_at ?? null,
        revision: p?.handoff?.revision ?? null,
      };
    } catch {
      window = null;
    }
  }
  return Object.freeze({
    schema: 1,
    generated_at: now.toISOString(),
    lab_root: labRoot,
    head: headCommit,
    commercial_ready: false,
    commercial_gate: SCM_LAB_COMMERCIAL_GATE,
    commercial_gate_state: "ACTIVE",
    physical_certification: "REQUIRED",
    handoff_window: window,
    digests: {
      desktop_provision_sha256: shaFile(desktop),
      service_provision_sha256: shaFile(service),
      adapter_sha256: shaFile(adapter),
      service_physical_sha256: shaFile(physical),
    },
  });
}

function main(argv = process.argv.slice(2)) {
  if (argv.length !== 2) throw new Error("SCM_LAB_REPORT_ARGUMENTS_REJECTED");
  const [lab, head] = argv;
  const report = buildLabCertifyReport(lab, head);
  const out = join(lab, "results", "scm-lab-certify-report.json");
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n", { flag: "w" });
  console.log(JSON.stringify(report));
  console.log(SCM_LAB_COMMERCIAL_GATE + "=ACTIVE");
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : "";
const self = fileURLToPath(import.meta.url);
if (invoked === self || (process.platform === "win32" && invoked.toLowerCase() === self.toLowerCase())) {
  try { main(); } catch (err) {
    console.error("SCM_LAB_REPORT_REJECTED=" + (err instanceof Error ? err.message : "UNKNOWN"));
    process.exitCode = 2;
  }
}
