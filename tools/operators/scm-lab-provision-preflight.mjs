#!/usr/bin/env node
/**
 * Laboratory SCM provision preflight. Allows only CamachoPosScmLab managed
 * paths. Never authorizes commercial Install / NSIS / commercial_ready.
 * Private keys and DPAPI blobs are neither opened nor printed.
 */
import { createHash, createPublicKey } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFileSync, statSync } from "node:fs";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertCamachoScmLabManagedPath,
  isCamachoScmLabManagedPath,
  SCM_LAB_COMMERCIAL_GATE,
  windowsPathKey,
} from "./scm-lab-path-policy.mjs";
import { assertHandoffWindowValid } from "./scm-lab-handoff-window.mjs";

const HEX64 = /^[a-f0-9]{64}$/;
const SID_SERVICE = /^S-1-5-80-(?:[0-9]+-){4}[0-9]+$/;
const SID_USER = /^S-1-5-21-(?:[0-9]+-){3}[0-9]+$/;
const SID_LOGON = /^S-1-5-5-[0-9]+-[0-9]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAMPLE_ID = /^018f0000-0000-7000-8000-0000000000a[1-5]$/i;
const COMMERCIAL_ROOT = /^[a-z]:\\programdata\\camachopos(?:\\|$)/i;

function pathOverlaps(a, b) {
  const left = windowsPathKey(a), right = windowsPathKey(b);
  return left === right || left.startsWith(right + "\\") || right.startsWith(left + "\\");
}

function requireCondition(ok, code) {
  if (!ok) throw new Error(code);
}

function pinnedKey(pem, expected, algorithm) {
  requireCondition(typeof pem === "string" && HEX64.test(expected ?? ""), "SCM_KEY_PIN_INVALID");
  let key;
  try { key = createPublicKey(pem); } catch { throw new Error("SCM_PUBLIC_KEY_INVALID"); }
  requireCondition(key.asymmetricKeyType === algorithm, "SCM_KEY_ALGORITHM_REJECTED");
  if (algorithm === "rsa") {
    requireCondition((key.asymmetricKeyDetails?.modulusLength ?? 0) >= 3072 &&
      key.asymmetricKeyDetails?.publicExponent === 65537n, "SCM_RECEIVER_KEY_TOO_WEAK");
  }
  const digest = createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex");
  requireCondition(digest === expected, "SCM_KEY_PIN_MISMATCH");
}

function labManagedPath(value) {
  assertCamachoScmLabManagedPath(value, "SCM_LAB_PATH_REJECTED");
  requireCondition(!COMMERCIAL_ROOT.test(value), "SCM_LAB_COMMERCIAL_ROOT_REJECTED");
}

const profileKeys = [
  "profile", "service_id", "service_sid", "installation_id", "device_id",
  "recipient_sid", "recipient_logon_sid", "recipient_session_id",
  "recipient_public_key_pem", "recipient_key_sha256", "capsule_file",
  "not_before", "expires_at", "revision", "poll_ms", "policy_reference",
];
const provisionKeys = [
  "version", "role", "handoff", "adapter_file", "adapter_sha256",
  "signer_public_key_pem", "signer_spki_sha256",
];

function exactKeys(object, keys, code) {
  requireCondition(object && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).sort().join("|") === keys.slice().sort().join("|"), code);
}

/** Metadata checks only. Native reader still validates custody on Windows. */
export function validateScmLabProvisionPair(service, desktop, shaOfAdapter, now = new Date()) {
  for (const [p, role, privateKey] of [
    [service, "SERVICE", "signer_private_file"],
    [desktop, "DESKTOP", "receiver_file"],
  ]) {
    exactKeys(p, [...provisionKeys, privateKey], "SCM_PROVISION_SHAPE_REJECTED");
    requireCondition(p.version === 1 && p.role === role, "SCM_PROVISION_ROLE_MISMATCH");
    exactKeys(p.handoff, profileKeys, "SCM_HANDOFF_SHAPE_REJECTED");
    const h = p.handoff;
    requireCondition(h.profile === "CAMACHO_WINDOWS_CHANNEL_HANDOFF_CANDIDATE_V1" &&
      h.service_id === "CamachoPOSLocalService" &&
      SID_SERVICE.test(h.service_sid ?? "") && SID_USER.test(h.recipient_sid ?? "") &&
      SID_LOGON.test(h.recipient_logon_sid ?? "") &&
      Number.isSafeInteger(h.recipient_session_id) && h.recipient_session_id > 0 &&
      UUID.test(h.installation_id ?? "") && UUID.test(h.device_id ?? "") &&
      !SAMPLE_ID.test(h.installation_id) && !SAMPLE_ID.test(h.device_id) &&
      h.installation_id.toLowerCase() !== h.device_id.toLowerCase() &&
      Number.isSafeInteger(h.revision) && h.revision > 0 &&
      Number.isSafeInteger(h.poll_ms) && h.poll_ms >= 100 && h.poll_ms <= 60000 &&
      typeof h.policy_reference === "string" && h.policy_reference.length > 0 &&
      h.policy_reference.length <= 256, "SCM_HANDOFF_IDENTITY_INVALID");
    assertHandoffWindowValid({ not_before: h.not_before, expires_at: h.expires_at }, now);
    for (const path of [p.adapter_file, p[privateKey], h.capsule_file]) labManagedPath(path);
    requireCondition(HEX64.test(p.adapter_sha256 ?? "") &&
      shaOfAdapter(p.adapter_file) === p.adapter_sha256, "SCM_NATIVE_ADAPTER_HASH_REJECTED");
    pinnedKey(p.signer_public_key_pem, p.signer_spki_sha256, "ed25519");
    pinnedKey(h.recipient_public_key_pem, h.recipient_key_sha256, "rsa");
  }
  requireCondition(!pathOverlaps(win32.dirname(service.signer_private_file),
    win32.dirname(desktop.receiver_file)), "SCM_PRIVATE_CUSTODY_NOT_SEPARATED");
  requireCondition(!pathOverlaps(service.signer_private_file, desktop.receiver_file) &&
    !pathOverlaps(service.signer_private_file, service.handoff.capsule_file) &&
    !pathOverlaps(desktop.receiver_file, desktop.handoff.capsule_file),
    "SCM_PRIVATE_PATH_COLLISION");
  requireCondition(windowsPathKey(service.adapter_file) === windowsPathKey(desktop.adapter_file) &&
    service.adapter_sha256 === desktop.adapter_sha256,
    "SCM_CROSS_ROLE_ADAPTER_MISMATCH");
  requireCondition(isDeepStrictEqual(service.handoff, desktop.handoff) &&
    service.signer_public_key_pem === desktop.signer_public_key_pem &&
    service.signer_spki_sha256 === desktop.signer_spki_sha256,
    "SCM_CROSS_ROLE_BINDING_MISMATCH");
  return Object.freeze({
    result: "SCM_LAB_PROVISION_METADATA_VALID",
    commercial_ready: false,
    physical_certification: "REQUIRED",
    commercial_gate: SCM_LAB_COMMERCIAL_GATE,
    lab_only: true,
  });
}

function readJson(file) {
  labManagedPath(file);
  return JSON.parse(readFileSync(file, "utf8"));
}

function hashAdapter(file) {
  const info = statSync(file);
  requireCondition(info.isFile() && info.size > 0 && info.size <= 8 * 1024 * 1024, "SCM_NATIVE_ADAPTER_MISSING");
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function runScmLabProvisionPreflight(servicePath, desktopPath, now = new Date()) {
  requireCondition(isCamachoScmLabManagedPath(servicePath) && isCamachoScmLabManagedPath(desktopPath),
    "SCM_LAB_PATH_REJECTED");
  const service = readJson(servicePath);
  const desktop = readJson(desktopPath);
  return validateScmLabProvisionPair(service, desktop, hashAdapter, now);
}

function main(argv = process.argv.slice(2)) {
  if (process.platform !== "win32") throw new Error("WINDOWS_REQUIRED");
  if (argv.length !== 2) throw new Error("SCM_LAB_PREFLIGHT_ARGUMENTS_REJECTED");
  const result = runScmLabProvisionPreflight(argv[0], argv[1]);
  console.log(JSON.stringify(result));
  console.log(`${SCM_LAB_COMMERCIAL_GATE}=ACTIVE`);
}

const invoked = process.argv[1] ? fileURLToPath(import.meta.url) === process.argv[1] ||
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase() : false;
if (invoked) {
  try { main(); } catch (err) {
    console.error("SCM_LAB_PREFLIGHT_REJECTED=" + (err instanceof Error ? err.message : "UNKNOWN"));
    process.exitCode = 2;
  }
}
