#!/usr/bin/env node
/**
 * Remint expired lab SCM provision JSON files while preserving DPAPI enrollments.
 * Never writes commercial ProgramData provisions. Never sets commercial_ready.
 * Create-once: refuses overwrite unless the existing handoff window is invalid
 * (or --force-expired is passed after the operator deletes both files).
 */
import { createHash, createPublicKey } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, statSync } from "node:fs";
import { isAbsolute, normalize, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeManifestPair } from "./windows-scm-manifest-pair.mjs";
import {
  buildLabHandoffWindow,
  decideLabProvisionRemint,
  resolveLabHandoffTtlSeconds,
} from "./scm-lab-handoff-window.mjs";
import { SCM_LAB_COMMERCIAL_GATE } from "./scm-lab-path-policy.mjs";

const fail = (code) => { throw new Error(code); };
const sha = (data) => createHash("sha256").update(data).digest("hex");
const uuid = (v) => typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const hex = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const sid = (v) => typeof v === "string" && /^S-1-5-21-(?:\d+-){3}\d+$/.test(v);
const logon = (v) => typeof v === "string" && /^S-1-5-5-\d+-\d+$/.test(v);
const serviceSid = (v) => typeof v === "string" && /^S-1-5-80-(?:\d+-){4}\d+$/.test(v);
const absoluteWindows = (p) => typeof p === "string" && /^[a-z]:\\/i.test(p) &&
  isAbsolute(p) && normalize(p) === p && !p.slice(2).includes(":");
const within = (path, base) => {
  const diff = relative(base, path);
  return diff.length > 0 && !diff.startsWith("..") && !isAbsolute(diff);
};

const PINNED_SERVICE_SID = "S-1-5-80-2399233179-3901739178-3110492099-2767556519-659945569";

function parsePublic(file) {
  if (!absoluteWindows(file) || !existsSync(file) || statSync(file).size > 8192) {
    fail("PUBLIC_ENROLLMENT_MISSING_OR_INVALID");
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

function readExistingWindow(desktopOutput, serviceOutput) {
  const desktopExists = existsSync(desktopOutput);
  const serviceExists = existsSync(serviceOutput);
  if (!desktopExists && !serviceExists) return null;
  if (desktopExists !== serviceExists) fail("PARTIAL_PROVISION_REQUIRES_REVIEW");
  const desktop = JSON.parse(readFileSync(desktopOutput, "utf8"));
  const service = JSON.parse(readFileSync(serviceOutput, "utf8"));
  if (!desktop?.handoff || !service?.handoff) fail("PARTIAL_PROVISION_REQUIRES_REVIEW");
  if (desktop.handoff.not_before !== service.handoff.not_before ||
      desktop.handoff.expires_at !== service.handoff.expires_at) {
    fail("PARTIAL_PROVISION_REQUIRES_REVIEW");
  }
  return { not_before: desktop.handoff.not_before, expires_at: desktop.handoff.expires_at };
}

export function assembleLabProvisionPair({
  lab,
  receiverEnrollment,
  signerEnrollment,
  installationId,
  deviceId,
  adapterFile,
  adapterSha256,
  receiverPrivate,
  signerPrivate,
  capsuleFile,
  now = new Date(),
  ttlSeconds = resolveLabHandoffTtlSeconds(),
  revision = 1,
}) {
  const window = buildLabHandoffWindow(now, ttlSeconds);
  const handoff = {
    profile: "CAMACHO_WINDOWS_CHANNEL_HANDOFF_CANDIDATE_V1",
    service_id: "CamachoPOSLocalService",
    service_sid: signerEnrollment.service_sid,
    installation_id: installationId,
    device_id: deviceId,
    recipient_sid: receiverEnrollment.recipient_sid,
    recipient_logon_sid: receiverEnrollment.recipient_logon_sid,
    recipient_session_id: receiverEnrollment.recipient_session_id,
    recipient_public_key_pem: receiverEnrollment.recipient_public_key_pem,
    recipient_key_sha256: receiverEnrollment.recipient_key_sha256,
    capsule_file: capsuleFile,
    not_before: window.not_before,
    expires_at: window.expires_at,
    revision,
    poll_ms: 250,
    policy_reference: "SCM_VM_PHYSICAL_LAB_ONLY",
  };
  const shared = {
    version: 1,
    handoff,
    adapter_file: adapterFile,
    adapter_sha256: adapterSha256,
    signer_public_key_pem: signerEnrollment.public_key_pem,
    signer_spki_sha256: signerEnrollment.spki_sha256,
  };
  return {
    service: { ...shared, role: "SERVICE", signer_private_file: signerPrivate },
    desktop: { ...shared, role: "DESKTOP", receiver_file: receiverPrivate },
    window,
  };
}

export function remintLabProvisions({
  lab,
  receiverPublicPath,
  signerPublicPath,
  installationId,
  deviceId,
  now = new Date(),
  force = false,
  unlinkExpired = true,
}) {
  if (!absoluteWindows(lab) || !/^C:\\CamachoPosScmLab\\[0-9a-f]{32}$/i.test(lab)) {
    fail("LAB_BINDING_REJECTED");
  }
  if (!uuid(installationId) || !uuid(deviceId)) fail("LAB_BINDING_REJECTED");
  const desktopOutput = join(lab, "desktop", "desktop-provision.json");
  const serviceOutput = join(lab, "service", "service-provision.json");
  const receiverPrivate = join(lab, "desktop", "private", "receiver.dpapi.json");
  const signerPrivate = join(lab, "service", "private", "signer.dpapi.json");
  const adapter = join(lab, "service", "camacho_windows_pipe.node");
  const capsule = join(lab, "results", "capsule.json");

  if (!absoluteWindows(receiverPublicPath) || !absoluteWindows(signerPublicPath) ||
      !within(receiverPublicPath, lab) || !within(signerPublicPath, lab)) {
    fail("PUBLIC_ENROLLMENT_OUTSIDE_LAB");
  }
  if (!existsSync(receiverPrivate)) fail("DESKTOP_DPAPI_CUSTODY_MISSING");
  if (!existsSync(adapter) || !statSync(adapter).isFile()) fail("PINNED_LAB_ADAPTER_MISSING_OR_MISMATCH");

  const existingWindow = readExistingWindow(desktopOutput, serviceOutput);
  const decision = decideLabProvisionRemint(existingWindow, now, { force });
  if (decision.action === "keep") {
    return {
      action: "keep",
      reason: decision.reason,
      commercial_ready: false,
      commercial_gate: SCM_LAB_COMMERCIAL_GATE,
      not_before: decision.not_before,
      expires_at: decision.expires_at,
      desktopOutput,
      serviceOutput,
    };
  }

  let previousRevision = 1;
  if (existingWindow && existsSync(desktopOutput)) {
    try {
      const prior = JSON.parse(readFileSync(desktopOutput, "utf8"));
      const rev = Number(prior?.handoff?.revision);
      if (Number.isInteger(rev) && rev > 0) previousRevision = rev;
    } catch {
      previousRevision = 1;
    }
  }

  if (existingWindow && unlinkExpired) {
    // Only public provision JSON is removed. DPAPI private enrollments stay.
    unlinkSync(desktopOutput);
    unlinkSync(serviceOutput);
  } else if (existsSync(desktopOutput) || existsSync(serviceOutput)) {
    fail("PROVISION_ALREADY_EXISTS");
  }

  const r = parsePublic(receiverPublicPath);
  const s = parsePublic(signerPublicPath);
  if (r.installation_id !== installationId || r.device_id !== deviceId ||
      !sid(r.recipient_sid) || !logon(r.recipient_logon_sid) ||
      !Number.isInteger(r.recipient_session_id) || r.recipient_session_id <= 0 ||
      !hex(r.recipient_key_sha256)) fail("RECEIVER_ENROLLMENT_REJECTED");
  if (!serviceSid(s.service_sid) || s.service_sid !== PINNED_SERVICE_SID ||
      !hex(s.spki_sha256)) fail("SIGNER_ENROLLMENT_REJECTED");

  const receiverKey = createPublicKey(r.recipient_public_key_pem);
  if (receiverKey.asymmetricKeyType !== "rsa" ||
      (receiverKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072 ||
      receiverKey.asymmetricKeyDetails?.publicExponent !== 65537n ||
      sha(receiverKey.export({ type: "spki", format: "der" })) !== r.recipient_key_sha256) {
    fail("RECEIVER_KEY_PIN_INVALID");
  }
  const signerKey = createPublicKey(s.public_key_pem);
  if (signerKey.asymmetricKeyType !== "ed25519" ||
      sha(signerKey.export({ type: "spki", format: "der" })) !== s.spki_sha256) {
    fail("SIGNER_KEY_PIN_INVALID");
  }

  const revision = existingWindow ? previousRevision + 1 : 1;

  const { service, desktop, window } = assembleLabProvisionPair({
    lab,
    receiverEnrollment: r,
    signerEnrollment: s,
    installationId,
    deviceId,
    adapterFile: adapter,
    adapterSha256: sha(readFileSync(adapter)),
    receiverPrivate,
    signerPrivate,
    capsuleFile: capsule,
    now,
    revision: Number.isFinite(revision) ? revision : 1,
  });
  writeManifestPair(desktopOutput, serviceOutput, desktop, service);
  return {
    action: "remint",
    reason: decision.reason,
    commercial_ready: false,
    commercial_gate: SCM_LAB_COMMERCIAL_GATE,
    not_before: window.not_before,
    expires_at: window.expires_at,
    revision: service.handoff.revision,
    desktopOutput,
    serviceOutput,
  };
}

async function main() {
  if (process.platform !== "win32") fail("WINDOWS_REQUIRED");
  const args = process.argv.slice(2).filter((a) => a !== "--force");
  const force = process.argv.includes("--force");
  if (args.length !== 5) fail("REMINT_ARGUMENTS_REJECTED");
  const [lab, receiverPath, signerPath, installationId, deviceId] = args;
  const result = remintLabProvisions({
    lab,
    receiverPublicPath: receiverPath,
    signerPublicPath: signerPath,
    installationId,
    deviceId,
    force,
  });
  console.log("SCM_LAB_REMINT_ACTION=" + result.action);
  console.log("SCM_LAB_REMINT_REASON=" + result.reason);
  console.log("SCM_LAB_HANDOFF_NOT_BEFORE=" + result.not_before);
  console.log("SCM_LAB_HANDOFF_EXPIRES_AT=" + result.expires_at);
  console.log("commercial_ready=false");
  console.log(SCM_LAB_COMMERCIAL_GATE + "=ACTIVE");
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : "";
const self = fileURLToPath(import.meta.url);
if (process.platform === "win32" ? invoked.toLowerCase() === self.toLowerCase() : invoked === self) {
  main().catch((e) => {
    console.error("SCM_LAB_REMINT_REJECTED=" + e.message);
    process.exitCode = 2;
  });
}
