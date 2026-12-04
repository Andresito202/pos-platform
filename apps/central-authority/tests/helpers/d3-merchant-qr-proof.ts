import { strict as assert } from "node:assert";
import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { BusinessAdministrationProvisionSchema, uuidV7 } from "@pos-platform/contracts";
import type { Pool } from "@pos-platform/database-postgres";
import { createDeviceRequestAuthorization } from "@pos-platform/device-trust";
import { createBusinessAdministrationHandler } from "../../src/business-administration-http.js";
import { createCentralRouter } from "../../src/central-router.js";
import { readCommercialJsonBody } from "../../src/commercial-https-request-boundary.js";
import { MerchantBusinessDestinationOperations } from "../../src/merchant-destination-business-operations.js";
import { createMerchantDestinationDeviceHandler } from "../../src/merchant-destination-device-http.js";
import { businessTestTls } from "./business-test-tls.js";

function pngChunk(type: string, data: Buffer): Buffer {
  const tagged = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of tagged) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, tagged, checksum]);
}

// No bank data: valid PNG container used only for the asset transport test.
function fixturePng(red = 0): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.from([0, red, 0, 0, 255]))), pngChunk("IEND", Buffer.alloc(0))]);
}

export async function proveQrOverHttps(input: {
  seed: Pool; pool: Pool; origin: string; rejectionVerifier: string; output: string;
  ids: { tenant: string; company: string; member: string; user: string };
  session: { setCookie: string; csrfToken: string };
}) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.D3_DISPOSABLE_IDENTITY_GATE !== "YES" ||
    input.origin !== "https://127.0.0.1:9443") throw Error("QR_PROOF_REQUIRES_DISPOSABLE_D3");
  const { seed, pool, origin, ids } = input;
  const grant = await seed.query(`
    INSERT INTO "authorization".user_role_assignments
      (id,tenant_id,tenant_membership_id,role_id,company_id,branch_id,status,valid_from,created_at,created_by_actor_type)
    SELECT $1,$2,$3,id,$4,NULL,'ACTIVE',now(),now(),'SYSTEM'
      FROM "authorization".roles WHERE code='OWNER' AND scope_type='BUSINESS' AND status='ACTIVE'
  `, [uuidV7(), ids.tenant, ids.member, ids.company]);
  assert.equal(grant.rowCount, 1, "D3 must provision an explicit company grant");

  const deviceId = uuidV7(), installationId = uuidV7(), credentialId = uuidV7();
  const deviceKey = generateKeyPairSync("ed25519");
  await seed.query(`
    INSERT INTO identity.device_registry
      (device_id,installation_id,tenant_id,company_id,device_key_id,device_public_key,device_public_key_algorithm,status,trust_key_id,trust_key_purpose,created_at,updated_at)
    VALUES($1,$2,$3,$4,$6,$5,'Ed25519','ACTIVE','D3_QR_TEST','DEVICE_TRUST',now(),now())
  `, [deviceId, installationId, ids.tenant, ids.company, Buffer.from(deviceKey.publicKey.export({ type: "spki", format: "pem" })), deviceId]);
  await seed.query(`
    INSERT INTO identity.device_credentials
      (credential_id,device_id,installation_id,tenant_id,company_id,device_key_id,trust_key_id,key_purpose,status,generation,issued_at,expires_at,credential_checksum,issuer_signature,created_at)
    VALUES($1,$2,$3,$4,$5,$8,'D3_QR_TEST','DEVICE_TRUST','ACTIVE',1,now(),now()+interval '1 hour',$6,$7,now())
  `, [credentialId, deviceId, installationId, ids.tenant, ids.company,
    createHash("sha256").update(credentialId).digest("hex"), Buffer.from("disposable CI fixture"), deviceId]);

  const policy = BusinessAdministrationProvisionSchema.parse({
    profile: "CAMACHO_BUSINESS_ADMINISTRATION_V1", origin, rp_id: "127.0.0.1", expected_database: "camacho_pos",
    rejection_verifier_file: "TEST_ONLY",
    migration_checksums: Object.fromEntries(["013_business_browser_sessions", "015_authorization_snapshot_sequences",
      "019_subscription_quotes", "020_subscription_payments", "022_license_activations", "023_license_offer_terms",
      "029_cash_register_master", "030_commercial_authorization_catalog", "031_business_owner_role",
      "032_tenant_initialization_permission", "033_cash_register_license_bindings"].map(id => [id, "a".repeat(64)])),
    license_policy: { profile: "CAMACHO_LICENSE_ACTIVATION_V1", policy_reference: "TEST_ONLY",
      subscription_grace_days: 3, grace_basis: "ELAPSED_24_HOURS", perpetual_use: "NO_EXPIRY",
      support_and_external_services: "SEPARATE", accepted_contract_policy_references: ["TEST_ONLY"], offline_capabilities: ["CASH_REGISTER"] },
    renderer: { directory: "TEST_ONLY", maximum_asset_bytes: 10000 },
    limits: { challenge_ms: 60000, session_ms: 300000, browser_ms: 300000, mfa_age_ms: 60000, reauthentication_ms: 300000,
      idle_ms: 300000, sql_lock_ms: 2000, sql_statement_ms: 10000, maximum_body_bytes: 16384, maximum_pending_flows: 10,
      requests_per_window: 100, maximum_buckets: 100, request_window_ms: 60000, maximum_login_per_account: 20,
      login_window_ms: 60000, maximum_login_per_address: 40 },
  });

  const dir = mkdtempSync(join(tmpdir(), "camacho-d3-qr-"));
  const signing = generateKeyPairSync("ed25519"), keyId = "d3-qr-test";
  const tls = businessTestTls();
  const server = createServer(tls);
  try {
    const path = join(dir, "issuer.pem");
    writeFileSync(path, signing.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    const browser = createBusinessAdministrationHandler(pool, policy, input.rejectionVerifier, null, null, false,
      new MerchantBusinessDestinationOperations(pool));
    const device = createMerchantDestinationDeviceHandler(pool, origin, {
      keyPath: path, keyId, environment: "SANDBOX",
      validFrom: new Date(Date.now() - 60_000).toISOString(),
      validUntil: new Date(Date.now() + 7_200_000).toISOString(),
    }, async (req, maximum) => (await readCommercialJsonBody(req, maximum)).raw, () => true);
    const routed = createCentralRouter(async (req, res) => {
      if (!await device(req, res)) { res.writeHead(404); res.end(); }
    }, browser);
    server.on("request", (req, res) => {
      void Promise.resolve(routed(req, res)).catch(() => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        if (!res.writableEnded) res.end('{"code":"QR_PROOF_ROUTER_FAILED"}');
      });
    });
    server.listen(9443, "127.0.0.1");
    await once(server, "listening");

    async function post(pathname: string, raw: string, headers: Record<string, string>) {
      return new Promise<{ status: number; json: unknown }>((resolve, reject) => {
        const req = request(origin + pathname, { method: "POST", ca: tls.cert,
          headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(raw)), ...headers } }, res => {
          const chunks: Buffer[] = [];
          res.on("data", data => chunks.push(Buffer.from(data)));
          res.on("error", reject);
          res.on("end", () => {
            try { resolve({ status: res.statusCode!, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
            catch (error) { reject(error); }
          });
        });
        req.on("error", reject);
        req.setTimeout(10_000, () => req.destroy(Error("QR_PROOF_TIMEOUT")));
        req.end(raw);
      });
    }
    const custody = { origin, "sec-fetch-site": "same-origin", cookie: input.session.setCookie.split(";")[0]!,
      "x-csrf-token": input.session.csrfToken };
    async function business(action: string, body: unknown) {
      const response = await post("/v1/business/merchant-destinations/" + action, JSON.stringify(body), custody);
      const result = response.json as Record<string, unknown>;
      assert.equal(response.status, 200, "QR admin " + action + ": " + String(result.code ?? ""));
      return result;
    }
    async function signedRequest(action: "snapshot" | "floor") {
      const path = "/v1/commercial/merchant-destinations/" + action;
      const requestId = uuidV7(), correlationId = uuidV7(), body = "{}";
      const response = await post(path, body, { "x-request-id": requestId, "x-correlation-id": correlationId,
        authorization: createDeviceRequestAuthorization({ method: "POST", path, requestId, correlationId, body, credentialId }, deviceKey.privateKey) });
      const result = response.json as Record<string, unknown>;
      assert.equal(response.status, 200, "QR device " + action + ": " + String(result.code ?? ""));
      return result;
    }
    const asset = await business("upload", { png_base64: fixturePng().toString("base64") });
    const draft = await business("create", { draft: { kind: "NEQUI_BUSINESS_QR", label: "Destino sintético D3",
      destination_reference: "CI-QR-TEST-ONLY", qr_asset_id: asset.id, qr_sha256: asset.sha256 } });
    assert.equal(draft.status, "DRAFT");
    const published = await business("publish", { id: draft.id, expected_version: draft.version });
    assert.equal(published.status, "PUBLISHED");
    const snapshot = await signedRequest("snapshot");
    const status = await signedRequest("floor");
    assert.ok(snapshot.artifact);
    assert.equal(typeof status.current_sequence, "number");
    const replacementAsset = await business("upload", { png_base64: fixturePng(255).toString("base64") });
    assert.notEqual(replacementAsset.id, asset.id);
    assert.notEqual(replacementAsset.sha256, asset.sha256);
    const replacement = await business("create", { draft: { kind: "NEQUI_BUSINESS_QR", label: "Reemplazo D3",
      destination_reference: "CI-REPLACEMENT", qr_asset_id: replacementAsset.id, qr_sha256: replacementAsset.sha256 } });
    await business("revoke", { id: published.id, expected_version: published.version });
    const next = await business("publish", { id: replacement.id, expected_version: replacement.version });
    const changed = await signedRequest("snapshot");
    await business("revoke", { id: next.id, expected_version: next.version });
    const cleared = await signedRequest("snapshot");
    writeFileSync(input.output, JSON.stringify({
      scope: { tenantId: ids.tenant, companyId: ids.company, installationId, environment: "SANDBOX" },
      keyId, publicKey: signing.publicKey.export({ type: "spki", format: "pem" }), artifact: snapshot.artifact,
      replacementArtifact: changed.artifact, replacementAssetId: replacementAsset.id, replacementDigest: replacementAsset.sha256,
      revokedArtifact: cleared.artifact, beforeAckFloor: status.floor, expectedSequence: status.current_sequence, expectedAssetId: asset.id, expectedDigest: asset.sha256,
    }), { mode: 0o600 });
  } finally {
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    rmSync(dir, { recursive: true, force: true });
  }
}
