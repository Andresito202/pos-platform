import * as z from "zod";
import { CashierDestinationSchema } from "./merchant-destination.js";

/**
 * QR-001 company-wide read projection. A QR payload is NEVER payment evidence.
 * Important: this contract alone does not authenticate its origin. The trusted
 * caller MUST verify Central issuer, signature, session and device binding
 * before passing a snapshot to applyVerifiedDestinationSnapshot().
 */
const Uuid = z.string().uuid();
export const DestinationSnapshotSchema = z.strictObject({
  tenant_id: Uuid,
  company_id: Uuid,
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  issued_at: z.string().datetime({ offset: true }),
  /** An expired snapshot MUST NOT be displayed as an active bank destination. */
  expires_at: z.string().datetime({ offset: true }),
  /** null is a signed revocation/empty published configuration. */
  destination: CashierDestinationSchema.nullable(),
  /** Optional multi-method projection: one company can publish up to three distinct kinds. */
  destinations: z.array(CashierDestinationSchema).max(3).optional(),
}).superRefine((s, ctx) => {
  if (s.destinations !== undefined) {
    const kinds = new Set(s.destinations.map(item => item.kind));
    if (kinds.size !== s.destinations.length) ctx.addIssue({code:"custom",path:["destinations"],message:"methods must have unique kinds"});
    if ((s.destination === null) !== (s.destinations.length === 0)) {
      ctx.addIssue({code:"custom",path:["destination"],message:"primary destination must match active methods"});
    }
    if (s.destination !== null && s.destinations.length > 0) {
      const first=s.destinations[0]!;
      // The compatibility primary omits heavy PNG bytes; the actual official
      // image appears once in destinations[]. All financial identifiers,
      // versions and digests must remain identical.
      const fields=["kind","label","destination_reference","qr_asset_id","qr_sha256","version"] as const;
      if(fields.some(key=>s.destination?.[key]!==first[key]) ||
         (s.destination.qr_png_base64!==undefined && s.destination.qr_png_base64!==first.qr_png_base64)) {
        ctx.addIssue({code:"custom",path:["destination"],message:"primary destination must be first method"});
      }
    }
  }
  if (Date.parse(s.expires_at) <= Date.parse(s.issued_at)) {
    ctx.addIssue({code:"custom",path:["expires_at"],message:"expiry must follow issuance"});
  }
});
export type DestinationSnapshot = z.infer<typeof DestinationSnapshotSchema>;
