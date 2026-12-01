import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalDatabase } from "@pos-platform/database-sqlite";
import { SignedDeviceTrustCredentialSchema } from "@pos-platform/contracts";
import {
  CentralDeviceCredentialIssuer,
  DeviceTrustVerifier,
  type CentralDeviceEnrollmentRepository,
} from "@pos-platform/device-trust";
import {
  DeviceEnrollmentService,
  DeviceIdentity,
  EncryptedFileSecretStore,
  InsecureDerivedKeyProvider,
  DeviceTrustCredentialStore,
} from "../src/index.js";
import { submitDeviceEnrollmentToCentral } from "../src/security/device-enrollment-central.js";

const directories: string[] = [];
async function directory(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), "pos-device-enrollment-central-"));
  directories.push(value);
  return value;
}
afterEach(() => {
  for (const value of directories.splice(0)) rmSync(value, { recursive: true, force: true });
});

const binding = {
  tenantId: "018f0000-0000-7000-8000-000000000001",
  companyId: "018f0000-0000-7000-8000-000000000002",
  installationId: "018f0000-0000-7000-8000-000000000003",
  deviceId: "018f0000-0000-7000-8000-000000000004",
};
const ISSUER = generateKeyPairSync("ed25519");
const ROOT = generateKeyPairSync("ed25519");
const TRUST_KEY_ID = "DEVICE_TRUST_TEST";
const ORIGIN = "https://central.example.dev";

async function fixture() {
  const dir = await directory();
  const database = LocalDatabase.open({ dataDirectory: dir });
  const secretDir = join(dir, "security");
  await mkdir(secretDir, { recursive: true });
  const provider = new InsecureDerivedKeyProvider(secretDir);
  const identityStore = new EncryptedFileSecretStore(
    secretDir,
    provider,
    `test-device:${binding.installationId}:${binding.deviceId}`,
  );
  const identity = DeviceIdentity.create(identityStore);
  identityStore.destroy();
  const credentialStore = new DeviceTrustCredentialStore(
    new EncryptedFileSecretStore(
      secretDir,
      provider,
      `test-credential:${binding.installationId}:${binding.deviceId}`,
    ),
  );
  const enrollment = new DeviceEnrollmentService(
    database,
    identity,
    binding,
    () => new Date("2026-09-16T12:00:00Z"),
    credentialStore,
  );
  return { database, identity, credentialStore, enrollment };
}

function activation(overrides: Record<string, unknown> = {}) {
  return {
    activation_id: "018f0000-0000-7000-8000-000000000010",
    tenant_id: binding.tenantId,
    company_id: binding.companyId,
    installation_id: binding.installationId,
    device_id: binding.deviceId,
    activation_secret: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-",
    status: "ISSUED" as const,
    issued_at: "2026-09-16T11:00:00Z",
    expires_at: "2026-09-16T13:00:00Z",
    version: 1,
    ...overrides,
  };
}

function verifier(): DeviceTrustVerifier {
  return new DeviceTrustVerifier(
    ROOT.publicKey,
    new Map([[TRUST_KEY_ID, { key: ISSUER.publicKey, status: "ACTIVE", validFrom: "2026-09-16T11:00:00Z" }]]),
    { now: () => new Date("2026-09-16T12:00:00Z"), accept: () => undefined },
  );
}

describe("submitDeviceEnrollmentToCentral", () => {
  it("fail-closes on non-HTTPS commercial origins", async () => {
    const { database, enrollment } = await fixture();
    await expect(
      submitDeviceEnrollmentToCentral({
        origin: "http://127.0.0.1:8443",
        authorization: "Bearer transport",
        activation: activation(),
        enrollment,
        verifier: verifier(),
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow("COMMERCIAL_HTTPS_ORIGIN_INVALID");
    database.close();
  });

  it("posts the prepared request and completes with the Central result", async () => {
    const { database, identity, enrollment } = await fixture();
    const repository: CentralDeviceEnrollmentRepository = {
      findDevice: async () => ({
        device_id: binding.deviceId,
        installation_id: binding.installationId,
        tenant_id: binding.tenantId,
        company_id: binding.companyId,
        device_key_id: identity.deviceKeyId(),
        device_public_key: identity.publicKeyPem(),
        status: "PENDING",
        trust_key_id: TRUST_KEY_ID,
        trust_key_purpose: "DEVICE_TRUST",
      }),
      consumeActivationAndIssueCredential: async () => true,
    };
    const issuer = new CentralDeviceCredentialIssuer(repository, ISSUER.privateKey, {
      now: () => new Date("2026-09-16T12:00:00Z"),
    });

    const transport = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(`${ORIGIN}/v1/device-enrollment`);
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer transport");
      expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
      const body = JSON.parse(String(init?.body));
      expect(body.activation_id).toBe(activation().activation_id);
      expect(body.device_key_id).toBe(identity.deviceKeyId());
      const centralResult = await issuer.issue({
        request: body,
        challenge: body.challenge,
        expires_at: "2026-09-17T12:00:00Z",
      });
      return Response.json({
        protocol_version: "1.0.0",
        request_id: "req",
        correlation_id: "corr",
        status: "SUCCEEDED",
        result_code: "ENROLLED",
        result: centralResult,
      });
    });

    const outcome = await submitDeviceEnrollmentToCentral(
      {
        origin: ORIGIN,
        authorization: "Bearer transport",
        activation: activation(),
        enrollment,
        verifier: verifier(),
        timeoutMs: 5_000,
      },
      transport,
    );

    expect(outcome.decision).toBe("READY");
    expect(outcome.result?.status).toBe("ENROLLED");
    expect(SignedDeviceTrustCredentialSchema.safeParse(outcome.result?.credential).success).toBe(true);
    expect(enrollment.prepare(activation()).decision).toBe("ALREADY_ENROLLED");
    expect(transport).toHaveBeenCalledOnce();
    database.close();
  });

  it("does not call Central when prepare is not READY", async () => {
    const { database, enrollment } = await fixture();
    const transport = vi.fn<typeof fetch>();
    const outcome = await submitDeviceEnrollmentToCentral(
      {
        origin: ORIGIN,
        authorization: "Bearer transport",
        activation: activation({ status: "REVOKED" }),
        enrollment,
        verifier: verifier(),
        timeoutMs: 5_000,
      },
      transport,
    );
    expect(outcome).toEqual({ decision: "ACTIVATION_REVOKED", result: null });
    expect(transport).not.toHaveBeenCalled();
    database.close();
  });
});
