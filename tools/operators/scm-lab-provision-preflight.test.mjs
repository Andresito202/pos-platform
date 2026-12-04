import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { validateScmLabProvisionPair } from "./scm-lab-provision-preflight.mjs";
import { validateScmProvisionPair } from "./scm-provision-preflight.mjs";
import { assembleLabProvisionPair } from "./scm-lab-remint-provisions.mjs";
import { SCM_LAB_COMMERCIAL_GATE } from "./scm-lab-path-policy.mjs";

const { publicKey: signer } = generateKeyPairSync("ed25519");
const { publicKey: recipient } = generateKeyPairSync("rsa", { modulusLength: 3072, publicExponent: 65537 });
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pem = (key) => key.export({ type: "spki", format: "pem" }).toString();
const pin = (key) => sha(key.export({ type: "spki", format: "der" }));
const lab = String.raw`C:\CamachoPosScmLab\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
const adapter = String.raw`${lab}\service\camacho_windows_pipe.node`;
const privateSigner = String.raw`${lab}\service\private\signer.dpapi.json`;
const privateReceiver = String.raw`${lab}\desktop\private\receiver.dpapi.json`;
const now = new Date("2026-11-29T21:00:00.000Z");
const fingerprint = sha(Buffer.from("native-adapter-lab-fixture"));

function pair(overrides = {}) {
  const handoff = {
    profile: "CAMACHO_WINDOWS_CHANNEL_HANDOFF_CANDIDATE_V1",
    service_id: "CamachoPOSLocalService",
    service_sid: "S-1-5-80-1-2-3-4-5",
    installation_id: "c52f7fc9-983d-4f2a-b5c3-a7e329642ab1",
    device_id: "da778270-95d5-432f-b38a-dde611e97fa6",
    recipient_sid: "S-1-5-21-1-2-3-1001",
    recipient_logon_sid: "S-1-5-5-1-2",
    recipient_session_id: 1,
    recipient_public_key_pem: pem(recipient),
    recipient_key_sha256: pin(recipient),
    capsule_file: String.raw`${lab}\results\capsule.json`,
    not_before: "2026-11-29T20:00:00.000Z",
    expires_at: "2026-11-29T22:00:00.000Z",
    revision: 1,
    poll_ms: 250,
    policy_reference: "SCM_VM_PHYSICAL_LAB_ONLY",
    ...overrides.handoff,
  };
  const common = {
    version: 1,
    adapter_file: adapter,
    adapter_sha256: fingerprint,
    signer_public_key_pem: pem(signer),
    signer_spki_sha256: pin(signer),
  };
  return [
    { ...common, role: "SERVICE", signer_private_file: privateSigner, handoff: structuredClone(handoff) },
    { ...common, role: "DESKTOP", receiver_file: privateReceiver, handoff: structuredClone(handoff) },
  ];
}

const adapterHash = () => fingerprint;
const validate = (s, d) => validateScmLabProvisionPair(s, d, adapterHash, now);

describe("SCM lab provision preflight", () => {
  it("validates lab paths and never claims commercial readiness", () => {
    const [s, d] = pair();
    assert.deepEqual(validate(s, d), {
      result: "SCM_LAB_PROVISION_METADATA_VALID",
      commercial_ready: false,
      physical_certification: "REQUIRED",
      commercial_gate: SCM_LAB_COMMERCIAL_GATE,
      lab_only: true,
    });
  });

  it("rejects expired LOCAL-04 handoff windows", () => {
    const [s, d] = pair({
      handoff: {
        not_before: "2026-11-03T19:00:00.000Z",
        expires_at: "2026-11-03T20:11:15.465Z",
      },
    });
    assert.throws(() => validate(s, d), /SCM_HANDOFF_WINDOW_INVALID/);
  });

  it("rejects sample identities, forged pins and cross-role drift", () => {
    const [s, d] = pair({
      handoff: { installation_id: "018f0000-0000-7000-8000-0000000000a1" },
    });
    assert.throws(() => validate(s, d), /SCM_HANDOFF_IDENTITY_INVALID/);
    const [s2, d2] = pair();
    d2.signer_spki_sha256 = "0".repeat(64);
    assert.throws(() => validate(s2, d2), /SCM_KEY_PIN_MISMATCH/);
    const [s3, d3] = pair();
    d3.handoff.recipient_session_id = 9;
    assert.throws(() => validate(s3, d3), /SCM_CROSS_ROLE_BINDING_MISMATCH/);
  });

  it("rejects commercial ProgramData roots inside lab validator", () => {
    const [s, d] = pair();
    s.adapter_file = String.raw`C:\ProgramData\CamachoPOS\native\camacho_windows_pipe.node`;
    d.adapter_file = s.adapter_file;
    assert.throws(() => validate(s, d), /SCM_LAB_PATH_REJECTED|SCM_LAB_COMMERCIAL_ROOT_REJECTED/);
  });

  it("keeps commercial preflight fail-closed on lab paths (isolation)", () => {
    const [s, d] = pair();
    assert.throws(
      () => validateScmProvisionPair(s, d, adapterHash, now),
      /SCM_NONCOMMERCIAL_PATH_REJECTED/,
    );
  });
});

describe("SCM lab provision assembly", () => {
  it("assembles a live lab pair with commercial_ready absent and gate policy", () => {
    const { service, desktop, window } = assembleLabProvisionPair({
      lab,
      receiverEnrollment: {
        recipient_sid: "S-1-5-21-1-2-3-1001",
        recipient_logon_sid: "S-1-5-5-1-2",
        recipient_session_id: 1,
        recipient_public_key_pem: pem(recipient),
        recipient_key_sha256: pin(recipient),
      },
      signerEnrollment: {
        service_sid: "S-1-5-80-1-2-3-4-5",
        public_key_pem: pem(signer),
        spki_sha256: pin(signer),
      },
      installationId: "c52f7fc9-983d-4f2a-b5c3-a7e329642ab1",
      deviceId: "da778270-95d5-432f-b38a-dde611e97fa6",
      adapterFile: adapter,
      adapterSha256: fingerprint,
      receiverPrivate: privateReceiver,
      signerPrivate: privateSigner,
      capsuleFile: String.raw`${lab}\results\capsule.json`,
      now,
      ttlSeconds: 1800,
      revision: 2,
    });
    assert.equal(service.role, "SERVICE");
    assert.equal(desktop.role, "DESKTOP");
    assert.equal(service.handoff.revision, 2);
    assert.equal(service.handoff.not_before, window.not_before);
    assert.equal(service.handoff.policy_reference, "SCM_VM_PHYSICAL_LAB_ONLY");
    assert.equal("commercial_ready" in service, false);
    assert.deepEqual(validate(service, desktop), {
      result: "SCM_LAB_PROVISION_METADATA_VALID",
      commercial_ready: false,
      physical_certification: "REQUIRED",
      commercial_gate: SCM_LAB_COMMERCIAL_GATE,
      lab_only: true,
    });
  });
});
