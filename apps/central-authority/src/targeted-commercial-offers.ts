import {
  CentralAdministrationOperation,
  TargetedOfferScopeSchema, TargetedOfferPublishSchema, TargetedOfferRevokeSchema,
  TargetedOfferGlobalListSchema, TargetedOffersListSchema, TargetedOfferRowSchema,
} from "@pos-platform/contracts";
import type { Pool, PoolClient } from "@pos-platform/database-postgres";
import { requireLicenseAdministrator } from "./license-administration.js";
import type { AuthenticatedBusinessSession } from "./business-browser-session-authority.js";

type OfferRecord = {
  id: string; title: string; terms: string; kind: string; discount_percent: number;
  published_at: Date; expires_at: Date; status: string;
};

const columns = `o.id,o.title,o.terms,o.kind,o.discount_percent,o.published_at,o.expires_at,
  CASE WHEN o.revoked_at IS NOT NULL THEN 'REVOKED'
       WHEN o.expires_at <= statement_timestamp() THEN 'EXPIRED' ELSE 'ACTIVE' END AS status`;

function view(row: OfferRecord, companyName: string) {
  return TargetedOfferRowSchema.parse({
    id: row.id, title: row.title, terms: row.terms, kind: row.kind,
    discountPercent: row.discount_percent, publishedAt: row.published_at.toISOString(),
    expiresAt: row.expires_at.toISOString(), status: row.status, companyName,
  });
}

export class TargetedOfferRejection extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

/** Only the known platform owner operation may write. Does not touch quotations, coupons, payment, or entitlements. */
export class GlobalTargetedOffers {
  constructor(private readonly pool: Pool, private readonly limits: {
    lockTimeoutMs: number; statementTimeoutMs: number; maximumReauthenticationAgeMs: number;
  }) {}

  async execute(sessionId: string, action: string, body: unknown) {
    if (action !== "list" && action !== "publish" && action !== "revoke") throw new TargetedOfferRejection(404, "TARGETED_OFFER_NOT_FOUND");
    const parsed = (action === "list" ? TargetedOfferScopeSchema : action === "publish"
      ? TargetedOfferPublishSchema : TargetedOfferRevokeSchema).safeParse(body);
    if (!parsed.success) throw new TargetedOfferRejection(400, "TARGETED_OFFER_INVALID");
    const { tenantId, companyId } = parsed.data;
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)", [
        `${this.limits.lockTimeoutMs}ms`, `${this.limits.statementTimeoutMs}ms`,
      ]);
      const actor = await requireLicenseAdministrator(c, sessionId, this.limits.maximumReauthenticationAgeMs,
        CentralAdministrationOperation.TENANT_INITIALIZE);
      await c.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.targeted_offer_writer','global-authorized',true)", [tenantId]);
      const company = (await c.query<{ name: string }>(`
        SELECT co.trade_name AS name FROM organization.companies co
        JOIN tenancy.tenants t ON t.id=co.tenant_id AND t.status='ACTIVE'
        WHERE co.tenant_id=$1 AND co.id=$2 AND co.status='ACTIVE' FOR SHARE OF co,t`, [tenantId, companyId])).rows[0];
      if (!company) throw new TargetedOfferRejection(404, "TARGETED_OFFER_COMPANY_NOT_FOUND");

      if (action === "publish") {
        const offer = TargetedOfferPublishSchema.parse(body);
        const result = await c.query(`
          INSERT INTO subscriptions.targeted_commercial_offers
            (id,tenant_id,company_id,kind,title,terms,discount_percent,expires_at,published_by)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9
          WHERE $8::timestamptz > statement_timestamp()
            AND $8::timestamptz <= statement_timestamp() + interval '90 days'
          ON CONFLICT (id) DO NOTHING`,
          [offer.id,tenantId,companyId,offer.kind,offer.title,offer.terms,offer.discountPercent,offer.expiresAt,actor.user_id]);
        if (result.rowCount !== 1) {
          const replay = await c.query(`SELECT 1 FROM subscriptions.targeted_commercial_offers
            WHERE id=$1 AND tenant_id=$2 AND company_id=$3 AND kind=$4 AND title=$5 AND terms=$6
              AND discount_percent=$7 AND expires_at=$8 AND published_by=$9`,
            [offer.id,tenantId,companyId,offer.kind,offer.title,offer.terms,offer.discountPercent,offer.expiresAt,actor.user_id]);
          if (replay.rowCount !== 1) throw new TargetedOfferRejection(409, "TARGETED_OFFER_EXPIRY_OR_RETRY_CONFLICT");
        }
      } else if (action === "revoke") {
        const { id } = TargetedOfferRevokeSchema.parse(body);
        const result = await c.query(`UPDATE subscriptions.targeted_commercial_offers
          SET revoked_at=statement_timestamp(),revoked_by=$4
          WHERE id=$1 AND tenant_id=$2 AND company_id=$3 AND revoked_at IS NULL`, [id,tenantId,companyId,actor.user_id]);
        if (result.rowCount !== 1 && (await c.query(`SELECT 1 FROM subscriptions.targeted_commercial_offers
          WHERE id=$1 AND tenant_id=$2 AND company_id=$3 AND revoked_at IS NOT NULL`, [id,tenantId,companyId])).rowCount !== 1) {
          throw new TargetedOfferRejection(404, "TARGETED_OFFER_NOT_FOUND");
        }
      }
      const list = await c.query<OfferRecord>(`SELECT ${columns} FROM subscriptions.targeted_commercial_offers o
        WHERE o.tenant_id=$1 AND o.company_id=$2 ORDER BY o.published_at DESC,o.id DESC LIMIT 50`,[tenantId,companyId]);
      const response = TargetedOfferGlobalListSchema.parse({ companyName: company.name, offers: list.rows.map(row => view(row, company.name)) });
      await c.query("COMMIT");
      return response;
    } catch (error) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { c.release(); }
  }
}

/** Called only after the BUSINESS authority sets RLS from verified browser custody. */
export async function listTargetedOffersForBusiness(c: PoolClient, session: AuthenticatedBusinessSession) {
  await c.query("SELECT set_config('app.targeted_offer_reader',$1,true),set_config('app.targeted_offer_writer','',true)", [session.membershipId]);
  const result = await c.query<OfferRecord & { company_name: string }>(`
    SELECT ${columns},co.trade_name AS company_name
      FROM subscriptions.targeted_commercial_offers o
      JOIN organization.companies co ON co.id=o.company_id AND co.tenant_id=o.tenant_id AND co.status='ACTIVE'
     WHERE o.tenant_id=$1 AND o.revoked_at IS NULL AND o.expires_at > statement_timestamp()
     ORDER BY o.published_at DESC,o.id DESC LIMIT 50`, [session.tenantId]);
  return TargetedOffersListSchema.parse({ offers: result.rows.map(row => view(row, row.company_name)) });
}
