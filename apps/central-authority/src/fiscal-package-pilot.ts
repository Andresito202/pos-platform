import {
  FiscalPackagePilotEnableSchema, FiscalPackagePilotIntakeSchema, FiscalPackagePilotLookupSchema,
  FiscalPackagePilotStatusSchema, FiscalPackagePilotSuspendSchema, uuidV7,
} from "@pos-platform/contracts";
import type { Pool, PoolClient } from "@pos-platform/database-postgres";
import { requireLicenseAdministrator } from "./license-administration.js";

export const FISCAL_PILOT_BRIDGE_PATH = "/v1/commercial/fiscal-package-pilot/intake";
export const FISCAL_PILOT_GLOBAL_PREFIX = "/v1/platform/fiscal-package-pilot/";
export const FISCAL_PILOT_GLOBAL_ROUTES = ["lookup", "enable", "suspend"].map(action => FISCAL_PILOT_GLOBAL_PREFIX + action);
type PilotRow = {
  id: string; order_id: string; payment_reference: string; tax_id: string; sku: string; paid_at: Date;
  paid_cop: string; document_count: number; state: "AWAITING_PROVIDER"|"ENABLED"|"SUSPENDED";
  version: number; expires_at: Date|null; certificate_expires_at: Date|null;
};

export class FiscalPackagePilotError extends Error {
  constructor(readonly code: string) { super(code); }
}
function reject(code: string): never { throw new FiscalPackagePilotError(code); }
export function fiscalPackagePilotProblem(error: unknown) {
  if (error instanceof FiscalPackagePilotError) {
    return { status: error.code === "FISCAL_PILOT_ORDER_NOT_FOUND" ? 404 : error.code === "FISCAL_PILOT_PLATFORM_AUTHORITY_REQUIRED" ? 403 : 409, code: error.code };
  }
  if (error instanceof Error && error.name === "ZodError") return { status:400, code:"FISCAL_PILOT_INPUT_INVALID" };
  return { status:503, code:"FISCAL_PILOT_UNAVAILABLE" };
}

export class FiscalPackagePilot {
  constructor(private readonly pool: Pool, private readonly config: { sku: string; documentCount: number }) {
    if (!/^[A-Z0-9][A-Z0-9._-]{0,79}$/.test(config.sku) ||
        !Number.isSafeInteger(config.documentCount) || config.documentCount < 1) reject("FISCAL_PILOT_CONFIG_INVALID");
  }

  private async transaction<T>(input: {tenantId:string;companyId:string}, run: (c:PoolClient)=>Promise<T>,
    admin?: {sessionId:string;reauthenticationMs:number; run:(actorId:string)=>void}) {
    const c = await this.pool.connect();
    let started = false;
    try {
      await c.query("BEGIN"); started = true;
      await c.query("SELECT set_config('lock_timeout','3s',true),set_config('statement_timeout','10s',true)");
      if (admin) {
        // This existing permission is assigned to PLATFORM_OWNER (032) and
        // must also have a live GLOBAL session with current MFA in this transaction.
        const actor = await requireLicenseAdministrator(c,admin.sessionId,admin.reauthenticationMs,"TENANT_INITIALIZE")
          .catch(error => {
            if (error instanceof Error && (error.message.startsWith("LICENSING_GLOBAL_") ||
                error.message.startsWith("LICENSING_CURRENT_"))) reject("FISCAL_PILOT_PLATFORM_AUTHORITY_REQUIRED");
            throw error;
          });
        admin.run(actor.user_id);
      }
      await c.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.company_id',$2,true)",[input.tenantId,input.companyId]);
      const value = await run(c);
      await c.query("COMMIT"); started = false; return value;
    } catch (error) { if (started) await c.query("ROLLBACK"); throw error; }
    finally { c.release(); }
  }

  private status(row: PilotRow, includeCertificate = false) {
    const expired = row.state === "ENABLED" && (row.expires_at === null || row.certificate_expires_at === null ||
      Math.min(row.expires_at.getTime(),row.certificate_expires_at.getTime()) <= Date.now());
    return FiscalPackagePilotStatusSchema.parse({
      orderId: row.order_id, state: expired ? "EXPIRED" : row.state, documents: row.document_count, version:row.version,
      expiresAt:row.expires_at?.toISOString() ?? null,
      ...(includeCertificate ? { certificateExpiresAt: row.certificate_expires_at?.toISOString() ?? null } : {}),
    });
  }

  private async lockedOrder(c:PoolClient, orderId:string):Promise<PilotRow> {
    const result=await c.query<PilotRow>("SELECT * FROM fiscal.package_pilot_orders WHERE order_id=$1 FOR UPDATE",[orderId]);
    return result.rows[0] ?? reject("FISCAL_PILOT_ORDER_NOT_FOUND");
  }
  private async requireMatchingCompany(c:PoolClient, scope:{tenantId:string;companyId:string}, taxId:string) {
    const company=await c.query("SELECT 1 FROM organization.companies WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE' AND tax_id_normalized=$3",
      [scope.tenantId,scope.companyId,taxId]);
    if(company.rowCount!==1) reject("FISCAL_PILOT_NIT_MISMATCH");
  }
  async intake(untrusted:unknown) {
    const o=FiscalPackagePilotIntakeSchema.parse(untrusted);
    if(o.sku!==this.config.sku || o.amountMinor%100!==0 || Date.parse(o.paidAt)>Date.now()) reject("FISCAL_PILOT_ORDER_INELIGIBLE");
    const pesos=String(o.amountMinor/100);
    return this.transaction(o,async c=>{
      await this.requireMatchingCompany(c,o,o.taxId);
      // Both identifiers are unique across tenant/company. Do not expose a
      // conflicting row from another company or substitute a payment.
      const result=await c.query<PilotRow>(`INSERT INTO fiscal.package_pilot_orders
        (id,tenant_id,company_id,tax_id,order_id,payment_reference,sku,paid_at,paid_cop,document_count)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,document_count
        FROM fiscal.document_package_offers WHERE document_count=$10 AND published AND sale_price_cop=$9
        ON CONFLICT DO NOTHING RETURNING *`,
        [uuidV7(),o.tenantId,o.companyId,o.taxId,o.orderId,o.paymentReference,o.sku,o.paidAt,pesos,this.config.documentCount]);
      const row=result.rows[0] ?? (await c.query<PilotRow>("SELECT * FROM fiscal.package_pilot_orders WHERE order_id=$1",[o.orderId])).rows[0];
      if(!row || row.tax_id!==o.taxId || row.payment_reference!==o.paymentReference || row.sku!==o.sku ||
          row.paid_cop!==pesos || row.paid_at.getTime()!==Date.parse(o.paidAt) || row.document_count!==this.config.documentCount)
        reject("FISCAL_PILOT_ORDER_CONFLICT");
      return this.status(row);
    });
  }

  async lookup(sessionId:string,reauthenticationMs:number,untrusted:unknown) {
    const o=FiscalPackagePilotLookupSchema.parse(untrusted);
    return this.transaction(o,async c=>{
      const row=(await c.query<PilotRow>("SELECT * FROM fiscal.package_pilot_orders WHERE order_id=$1",[o.orderId])).rows[0];
      if(!row) return reject("FISCAL_PILOT_ORDER_NOT_FOUND");
      return this.status(row, true);
    },{sessionId,reauthenticationMs,run:()=>{}});
  }

  async enable(sessionId:string,reauthenticationMs:number,untrusted:unknown) {
    const o=FiscalPackagePilotEnableSchema.parse(untrusted);
    if(Date.parse(o.startsAt)>Date.now() || Date.parse(o.expiresAt)<=Date.now() ||
        Date.parse(o.certificateExpiresAt)<=Date.now()) reject("FISCAL_PILOT_PROVIDER_EVIDENCE_INVALID");
    let actorId="";
    return this.transaction(o,async c=>{
      const row=await this.lockedOrder(c,o.orderId);
      if(row.version!==o.expectedVersion || row.state!=="AWAITING_PROVIDER") reject("FISCAL_PILOT_TRANSITION_REJECTED");
      if(row.tax_id!==o.confirmedTaxId) reject("FISCAL_PILOT_NIT_MISMATCH");
      await this.requireMatchingCompany(c,o,row.tax_id);
      // The immutable purchase id is generated by Central, and links back to
      // the unique commercial order and payment. The existing 039 trigger
      // also verifies price, holder and the exact offer validity at insertion.
      const purchased=await c.query(`INSERT INTO fiscal.document_package_purchases
        (id,tenant_id,company_id,tax_id,payment_reference,acquired,provider_cost_cop,sale_price_cop,starts_at,expires_at)
        SELECT $1,$2,$3,$4,$1,document_count,provider_cost_cop,sale_price_cop,$6,$7
        FROM fiscal.document_package_offers
        WHERE document_count=$5 AND published AND sale_price_cop=$8
          AND $7::timestamptz-$6::timestamptz=make_interval(days=>validity_days)
        ON CONFLICT DO NOTHING RETURNING id`,
        [row.id,o.tenantId,o.companyId,row.tax_id,row.document_count,o.startsAt,o.expiresAt,row.paid_cop]);
      if(purchased.rowCount!==1) reject("FISCAL_PILOT_OFFER_OR_VALIDITY_MISMATCH");
      const updated=(await c.query<PilotRow>(`UPDATE fiscal.package_pilot_orders SET state='ENABLED',version=version+1,
        purchase_id=id,provider_reference=$2,expires_at=$3,certificate_expires_at=$4 WHERE id=$1 RETURNING *`,[row.id,o.providerReference,o.expiresAt,o.certificateExpiresAt])).rows[0]!;
      await this.event(c,o,row,updated,actorId,"PROVIDER_EVIDENCE_VERIFIED");
      return this.status(updated, true);
    },{sessionId,reauthenticationMs,run:id=>{actorId=id;}});
  }

  async suspend(sessionId:string,reauthenticationMs:number,untrusted:unknown) {
    const o=FiscalPackagePilotSuspendSchema.parse(untrusted);
    let actorId="";
    return this.transaction(o,async c=>{
      const row=await this.lockedOrder(c,o.orderId);
      if(row.version!==o.expectedVersion || row.state!=="ENABLED") reject("FISCAL_PILOT_TRANSITION_REJECTED");
      const updated=(await c.query<PilotRow>(`UPDATE fiscal.package_pilot_orders SET state='SUSPENDED',version=version+1
        WHERE id=$1 RETURNING *`,[row.id])).rows[0]!;
      await this.event(c,o,row,updated,actorId,o.reason);
      return this.status(updated, true);
    },{sessionId,reauthenticationMs,run:id=>{actorId=id;}});
  }
  private async event(c:PoolClient,o:{tenantId:string;companyId:string},prior:PilotRow,next:PilotRow,actorId:string,reason:string) {
    await c.query(`INSERT INTO fiscal.package_pilot_events(id,tenant_id,company_id,order_id,actor_id,version,previous_state,next_state,reason)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[uuidV7(),o.tenantId,o.companyId,prior.id,actorId,next.version,prior.state,next.state,reason]);
  }
}
