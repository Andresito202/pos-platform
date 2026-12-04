import { createHash, createPublicKey } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalDatabase } from "@pos-platform/database-sqlite";
import { TrustedClockGuard } from "../src/security/trusted-clock.js";
import { MERCHANT_DESTINATION_KEY_PURPOSE, MerchantDestinationSnapshotVerifier } from "../src/security/merchant-destination-snapshot-verifier.js";
import { MerchantDestinationActivationService } from "../src/payments/merchant-destination-activation.js";
import { SqliteMerchantDestinationProjectionStore } from "../src/payments/sqlite-merchant-destination-projection-store.js";
import { visibleCompanyDestinations } from "../src/payments/merchant-destination-projection.js";

const fixture = process.env.MERCHANT_QR_D3_EVIDENCE;

it.skipIf(!fixture)("verifies the Central-issued QR and persists it in the real Caja SQLite projection", async () => {
  const evidence = JSON.parse(readFileSync(fixture!, "utf8")) as {
    scope: { tenantId: string; companyId: string; installationId: string; environment: "SANDBOX" };
    keyId: string; publicKey: string; artifact: unknown; beforeAckFloor: number | null;
    replacementArtifact: unknown; replacementAssetId: string; replacementDigest: string; revokedArtifact: unknown; expectedSequence: number; expectedAssetId: string; expectedDigest: string;
  };
  const path = mkdtempSync(join(tmpdir(), "camacho-qr-projection-"));
  try {
    const db = LocalDatabase.open({ dataDirectory: path });
    try {
      const store = new SqliteMerchantDestinationProjectionStore(db);
      const keys = new Map([[evidence.keyId, { key: createPublicKey(evidence.publicKey),
        purpose: MERCHANT_DESTINATION_KEY_PURPOSE, status: "ACTIVE" as const }]]);
      const activation = new MerchantDestinationActivationService(new MerchantDestinationSnapshotVerifier(keys, new TrustedClockGuard(db)),
        store, { floorFor: async () => evidence.beforeAckFloor });
      expect(await activation.acceptSigned(evidence.artifact, evidence.scope)).toEqual({ kind: "ACTIVATED", sequence: evidence.expectedSequence });
      const saved = store.load(evidence.scope);
      expect(saved).not.toBeNull();
      const destinations = visibleCompanyDestinations(saved!, evidence.scope, new Date().toISOString());
      expect(destinations).toHaveLength(1);
      const qr = destinations[0]!;
      expect(qr).toMatchObject({ kind: "NEQUI_BUSINESS_QR", destination_reference: "CI-QR-TEST-ONLY",
        qr_asset_id: evidence.expectedAssetId, qr_sha256: evidence.expectedDigest });
      expect(createHash("sha256").update(Buffer.from(qr.qr_png_base64!, "base64")).digest("hex")).toBe(evidence.expectedDigest);
      expect((await activation.acceptSigned(evidence.replacementArtifact, evidence.scope)).kind).toBe("ACTIVATED");
      const replacements = visibleCompanyDestinations(store.load(evidence.scope)!, evidence.scope, new Date().toISOString());
      expect(replacements).toHaveLength(1);
      expect(replacements[0]).toMatchObject({ destination_reference: "CI-REPLACEMENT",
        qr_asset_id: evidence.replacementAssetId, qr_sha256: evidence.replacementDigest });
      expect(createHash("sha256").update(Buffer.from(replacements[0]!.qr_png_base64!, "base64")).digest("hex"))
        .toBe(evidence.replacementDigest);

      expect((await activation.acceptSigned(evidence.revokedArtifact, evidence.scope)).kind).toBe("ACTIVATED");
      expect(visibleCompanyDestinations(store.load(evidence.scope)!, evidence.scope, new Date().toISOString())).toEqual([]);
    } finally { db.close(); }
  } finally { rmSync(path, { recursive: true, force: true }); }
});
