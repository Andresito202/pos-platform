import { createHash, createPublicKey } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import * as z from "zod";
import {
  DeviceEnrollmentActivationSchema,
  UuidSchema,
  validateCommercialHttpsOrigin,
  validateCommercialPosRegistration,
  type NativeClientRegistration,
} from "@pos-platform/contracts";
import { DeviceTrustVerifier } from "@pos-platform/device-trust";
import type { LocalDatabaseComponent } from "../local-database-component.js";
import type { ServiceConfig } from "../config.js";
import { CommercialDeviceCredentialProvider } from "../security/commercial-device-credential.js";
import { DeviceEnrollmentService } from "../security/device-enrollment-service.js";
import { submitDeviceEnrollmentToCentral } from "../security/device-enrollment-central.js";
import { DeviceTrustCredentialStore } from "../security/device-trust-credential-store.js";
import { EncryptedFileSecretStore, type SecretStoreKeyProvider } from "../security/encrypted-secret-store.js";
import { LocalSecurityComponent } from "../security/local-security-component.js";
import { acknowledgeLicenseLocalAcceptance, downloadLicenseCapacity } from "../security/license-capacity-download.js";
import {
  commercialLicenseCapacitySealStore,
  LicenseCapacityGate,
  LicenseCapacityProvisionSchema,
  parseLicenseCapacityKeys,
  readLicenseCapacityProvision,
} from "../security/license-capacity-gate.js";
import type { DeviceCredentialProvider } from "../sync/device-credential.js";
import { TrustedClockGuard } from "../security/trusted-clock.js";
import { AndroidBusinessNativeCentralClient } from "./android-business-native-central.js";

const ms = z.number().int().positive().max(60_000);

/** Installer-owned Android commercial custody. Presence alone never authenticates. */
export const AndroidCommercialProvisionSchema = z.strictObject({
  profile: z.literal("CAMACHO_ANDROID_COMMERCIAL_V2"),
  environment: z.enum(["PREPRODUCTION", "PRODUCTION"]),
  registration: z.strictObject({
    clientId: z.string(),
    redirectUri: z.string(),
    authorizationOrigin: z.string(),
    platform: z.literal("ANDROID"),
    androidPackageId: z.string(),
    androidSigningCertificateSha256: z.string(),
  }),
  rp_id: z.string(),
  webauthn_origin: z.string(),
  audience: z.string().min(1).max(128),
  device_trust_root_public_key_pem: z.string().min(80).max(4096),
  device_trust_root_spki_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  device_trust_operational_keys: z.array(z.unknown()).min(1).max(32),
  request_timeout_ms: ms,
  sync_origin: z.string().optional(),
  /** One-shot Central enrollment activation + transport bearer file (absolute). */
  device_enrollment: z.strictObject({
    activation: DeviceEnrollmentActivationSchema,
    transport_token_file: z.string().refine(isAbsolute),
  }).optional(),
  license_activation: z.strictObject({
    activation_id: UuidSchema,
    register_id: UuidSchema,
    keys: LicenseCapacityProvisionSchema.shape.keys,
  }).optional(),
});

export type AndroidCommercialProvision = z.infer<typeof AndroidCommercialProvisionSchema>;

export function readAndroidCommercialProvision(
  path: string,
  centralOrigin: string | undefined,
): AndroidCommercialProvision {
  if (!isAbsolute(path)) throw new Error("ANDROID_COMMERCIAL_MANAGED_ABSOLUTE_FILE_REQUIRED");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 131_072) {
    throw new Error("ANDROID_COMMERCIAL_MANAGED_FILE_REJECTED");
  }
  const parsed = AndroidCommercialProvisionSchema.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path))),
  );
  validateCommercialPosRegistration(parsed.registration, parsed.rp_id, parsed.webauthn_origin);
  if (parsed.registration.androidPackageId !== "co.camachopos.colombia") throw new Error("ANDROID_COMMERCIAL_PACKAGE_REJECTED");
  if (!centralOrigin || parsed.registration.authorizationOrigin !== new URL(centralOrigin).origin) {
    throw new Error("ANDROID_COMMERCIAL_CENTRAL_ORIGIN_MISMATCH");
  }
  if (parsed.sync_origin !== undefined) validateCommercialHttpsOrigin(parsed.sync_origin);
  const root = createPublicKey(parsed.device_trust_root_public_key_pem);
  if (
    root.asymmetricKeyType !== "ed25519"
    || createHash("sha256").update(root.export({ type: "spki", format: "der" })).digest("hex")
      !== parsed.device_trust_root_spki_sha256
  ) {
    throw new Error("ANDROID_COMMERCIAL_PROVISIONED_ROOT_REJECTED");
  }
  return Object.freeze({
    ...parsed,
    registration: Object.freeze({ ...parsed.registration }) as NativeClientRegistration & {
      platform: "ANDROID";
      androidPackageId: string;
      androidSigningCertificateSha256: string;
    },
  });
}

export type AndroidNativeCentralDeps = {
  readonly config: ServiceConfig;
  readonly database: LocalDatabaseComponent;
  readonly security: LocalSecurityComponent;
  readonly keyProvider: SecretStoreKeyProvider;
  readonly securityDirectory: string;
  readonly now: () => Date;
};

function readEnrollmentTransportAuthorization(tokenFile: string): string {
  if (!isAbsolute(tokenFile)) throw new Error("DEVICE_ENROLLMENT_TRANSPORT_TOKEN_FILE_REQUIRED");
  const stat = lstatSync(tokenFile);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 32 || stat.size > 4096) {
    throw new Error("DEVICE_ENROLLMENT_TRANSPORT_TOKEN_FILE_REJECTED");
  }
  const token = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(tokenFile)).trim();
  if (token.length < 32 || token.includes("\n") || token.includes("\r")) {
    throw new Error("DEVICE_ENROLLMENT_TRANSPORT_TOKEN_INVALID");
  }
  return token.startsWith("Bearer ") ? token : `Bearer ${token}`;
}

function buildDeviceTrustVerifier(
  provision: AndroidCommercialProvision,
  database: LocalDatabaseComponent["database"],
  now: () => Date,
): DeviceTrustVerifier {
  const keys = new Map();
  const root = createPublicKey(provision.device_trust_root_public_key_pem);
  const verifier = new DeviceTrustVerifier(root, keys, {
    now,
    accept: (at) => new TrustedClockGuard(database).accept(at),
  });
  for (const raw of provision.device_trust_operational_keys) {
    const checked = verifier.verifyOperationalKey(raw);
    if (checked.decision !== "VALID" || !checked.value) {
      throw new Error("ANDROID_COMMERCIAL_OPERATIONAL_KEY_REJECTED");
    }
    const k = checked.value;
    if (keys.has(k.key_id)) throw new Error("ANDROID_COMMERCIAL_OPERATIONAL_KEY_DUPLICATE");
    keys.set(k.key_id, {
      key: createPublicKey(k.public_key_pem),
      status: k.status,
      validFrom: k.valid_from,
    });
  }
  return verifier;
}

/**
 * Productive enrollment caller: prepare → POST /v1/device-enrollment → complete.
 * Idempotent when already enrolled. Fail-closed without HTTPS origin / binding.
 */
export async function enrollAndroidDeviceFromProvision(
  deps: AndroidNativeCentralDeps,
  transport: typeof fetch = fetch,
): Promise<{ decision: string; enrolled: boolean }> {
  const path = deps.config.android_commercial_provision_file;
  const origin = deps.config.central_base_url;
  if (!path || !origin) throw new Error("ANDROID_COMMERCIAL_PROVISION_REQUIRED");
  if (deps.security.protection !== "OS_BOUND") throw new Error("ANDROID_COMMERCIAL_OS_BOUND_REQUIRED");
  const provision = readAndroidCommercialProvision(path, origin);
  validateCommercialHttpsOrigin(origin);
  if (!provision.device_enrollment) throw new Error("DEVICE_ENROLLMENT_NOT_PROVISIONED");

  const binding = {
    tenantId: deps.config.tenant_id,
    companyId: deps.config.company_id,
    installationId: deps.config.installation_id,
    deviceId: deps.config.device_id,
  };
  if (!deps.security.matchesDeviceBinding(binding)) throw new Error("DEVICE_ENROLLMENT_BINDING_MISMATCH");

  const activation = provision.device_enrollment.activation;
  if (
    activation.tenant_id !== binding.tenantId
    || activation.company_id !== binding.companyId
    || activation.installation_id !== binding.installationId
    || activation.device_id !== binding.deviceId
  ) {
    throw new Error("DEVICE_ENROLLMENT_BINDING_MISMATCH");
  }

  const credentialSecrets = new EncryptedFileSecretStore(
    deps.securityDirectory,
    deps.keyProvider,
    `device-trust:${binding.installationId}:${binding.deviceId}`,
  );
  try {
    const credentials = new DeviceTrustCredentialStore(credentialSecrets);
    if (credentials.has()) return { decision: "ALREADY_ENROLLED", enrolled: true };

    const enrollment = new DeviceEnrollmentService(
      deps.database.database,
      deps.security.identity,
      binding,
      deps.now,
      credentials,
    );
    const verifier = buildDeviceTrustVerifier(provision, deps.database.database, deps.now);
    const authorization = readEnrollmentTransportAuthorization(provision.device_enrollment.transport_token_file);
    const outcome = await submitDeviceEnrollmentToCentral({
      origin,
      authorization,
      activation,
      enrollment,
      verifier,
      timeoutMs: provision.request_timeout_ms,
    }, transport);
    if (outcome.decision === "ALREADY_ENROLLED" || outcome.decision === "PENDING") {
      return { decision: outcome.decision, enrolled: credentials.has() };
    }
    if (outcome.decision !== "READY" || outcome.result === null) {
      throw new Error(`DEVICE_ENROLLMENT_${outcome.decision}`);
    }
    return { decision: "READY", enrolled: true };
  } finally {
    credentialSecrets.destroy();
  }
}

/**
 * Compose DeviceProof + Central native client when Android commercial provision
 * and enrolled Device Trust are present. Returns null fail-closed otherwise —
 * never invents credentials or SSA.
 *
 * Call `enrollAndroidDeviceFromProvision` first when installer-owned
 * `device_enrollment` is present and credentials are still missing.
 */
export function createAndroidCentralServices(
  deps: AndroidNativeCentralDeps,
  transport: typeof fetch = fetch,
): {
  client: AndroidBusinessNativeCentralClient;
  sync?: { origin: string; credentials: DeviceCredentialProvider };
  destroy(): void;
} | null {
  const path = deps.config.android_commercial_provision_file;
  const origin = deps.config.central_base_url;
  if (!path || !origin) return null;
  if (deps.security.protection !== "OS_BOUND") return null;

  let provision: AndroidCommercialProvision;
  try {
    provision = readAndroidCommercialProvision(path, origin);
  } catch {
    return null;
  }
  validateCommercialHttpsOrigin(origin);
  if (provision.registration.authorizationOrigin !== origin) return null;

  const binding = {
    tenantId: deps.config.tenant_id,
    companyId: deps.config.company_id,
    installationId: deps.config.installation_id,
    deviceId: deps.config.device_id,
  };
  if (!deps.security.matchesDeviceBinding(binding)) return null;

  const credentialSecrets = new EncryptedFileSecretStore(
    deps.securityDirectory,
    deps.keyProvider,
    `device-trust:${binding.installationId}:${binding.deviceId}`,
  );
  try {
    const credentials = new DeviceTrustCredentialStore(credentialSecrets);
    if (!credentials.has()) {
      credentialSecrets.destroy();
      return null;
    }
    const verifier = buildDeviceTrustVerifier(provision, deps.database.database, deps.now);
    const provider = new CommercialDeviceCredentialProvider(
      deps.security,
      deps.database,
      credentials,
      verifier,
      binding,
    );
    // Force fail-closed check before returning a live client.
    provider.requireVerifiedCredentialId();
    const activation = provision.license_activation;
    const licensePath = deps.config.license_capacity_provision_file;
    if (activation && !licensePath) {
      credentialSecrets.destroy();
      return null;
    }
    const acceptLicense = activation && licensePath
      ? managedLicenseAcceptance(deps, provider, origin, licensePath, activation, provision.request_timeout_ms,
        provision.environment === "PREPRODUCTION")
      : undefined;
    const client = new AndroidBusinessNativeCentralClient(
      origin,
      provider,
      transport,
      provision.request_timeout_ms,
      { clientId: provision.registration.clientId, redirectUri: provision.registration.redirectUri, audience: provision.audience },
      acceptLicense,
    );
    const sync = provision.sync_origin === undefined ? undefined : {
      origin: provision.sync_origin,
      credentials: {
        isProvisioned() {
          try { return Boolean(provider.requireVerifiedCredentialId()); }
          catch { return false; }
        },
        authorization: provider.syncAuthorization.bind(provider, deps.config.branch_id),
      },
    };
    return { client, ...(sync ? { sync } : {}), destroy: () => credentialSecrets.destroy() };
  } catch {
    credentialSecrets.destroy();
    return null;
  }
}

function managedLicenseAcceptance(
  deps: AndroidNativeCentralDeps,
  provider: CommercialDeviceCredentialProvider,
  origin: string,
  provisionFile: string,
  activation: NonNullable<AndroidCommercialProvision["license_activation"]>,
  timeoutMs: number,
  acknowledgePreproduction: boolean,
): () => Promise<void> {
  parseLicenseCapacityKeys(activation.keys);
  const database = deps.database.database;
  const scope = {
    tenantId: deps.config.tenant_id,
    companyId: deps.config.company_id,
    branchId: deps.config.branch_id,
    installationId: deps.config.installation_id,
    deviceId: deps.config.device_id,
  };
  const gate = new LicenseCapacityGate(
    database,
    () => readLicenseCapacityProvision(provisionFile),
    deps.now,
    commercialLicenseCapacitySealStore(provisionFile, scope.installationId),
  );
  return async () => {
    const result = await downloadLicenseCapacity({
      origin,
      activationId: activation.activation_id,
      provisionFile,
      trustKeys: activation.keys,
      binding: scope,
      allocation: { branchId: scope.branchId, registerId: activation.register_id },
      database,
      provider,
      timeoutMs,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (result.status === "REVOKED") throw new Error("LICENSE_REVOKED");
    if (result.status === "STAGED") {
      // Only the already-installed, locally verified permission can keep the
      // register online. Never acknowledge the future artifact as accepted.
      const denied = gate.authorize(scope, activation.register_id);
      if (denied) throw new Error(denied);
      return;
    }
    if (!result.usableNow) throw new Error("LICENSE_NOT_YET_VALID");
    const denied = gate.authorize(scope, activation.register_id);
    if (denied) throw new Error(denied);
    if (acknowledgePreproduction) {
      await acknowledgeLicenseLocalAcceptance({
        origin, activationId: activation.activation_id, payloadChecksum: result.payloadChecksum, timeoutMs, provider,
      });
    }
  };
}

export function androidSecurityDirectory(dataDirectory: string): string {
  return join(dataDirectory, "..", "security");
}
