import { createHash } from "node:crypto";
import {
  CentralAdministrationOperation, OFFER_CAMPAIGN_LIMIT, uuidV7,
  OfferCampaignDraftSchema, OfferCampaignPublishSchema, OfferCampaignRevokeSchema,
  OfferCampaignDirectorySchema, OfferCampaignPreviewSchema, OfferCampaignReceiptSchema,
  OfferCampaignHistorySchema, OfferAlertAcknowledgeSchema, OfferAlertsSchema, OfferCampaignResponsesSchema,
  type OfferCampaignDraft, type OfferCampaignPublish,
} from "@pos-platform/contracts";
import type { Pool, PoolClient } from "@pos-platform/database-postgres";
import type { AuthenticatedBusinessSession } from "./business-browser-session-authority.js";
import { requireLicenseAdministrator } from "./license-administration.js";
import { TargetedOfferRejection } from "./targeted-commercial-offers.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Row = { id:string; mode:string; title:string; recipient_count:number; published_at:Date; expires_at:Date; revoked_at:Date|null; request_digest:string; published_by:string; status:string };
type Recipient = { tenantId:string; companyId:string; companyName:string; organizationName:string };
const state = `CASE WHEN revoked_at IS NOT NULL THEN 'REVOKED' WHEN expires_at <= statement_timestamp() THEN 'EXPIRED' ELSE 'ACTIVE' END AS status`;
const receipt = (r:Row) => OfferCampaignReceiptSchema.parse({
  id:r.id,mode:r.mode,title:r.title,recipientCount:r.recipient_count,status:r.status,publishedAt:r.published_at.toISOString(),expiresAt:r.expires_at.toISOString(),
});
function bad(): never { throw new TargetedOfferRejection(400,"CAMPAIGN_INVALID"); }
function changed(): never { throw new TargetedOfferRejection(409,"CAMPAIGN_PREVIEW_CHANGED"); }
function canonicalAudience(draft: OfferCampaignDraft) {
  const a=draft.audience;
  if(a.mode==="ALL")return a;
  const entries=a.mode==="ONE"?[a.recipient]:a.recipients;
  return {mode:a.mode,recipients:[...entries].sort((l,r)=>key(l).localeCompare(key(r)))};
}
const key = (r:{tenantId:string;companyId:string}) => r.tenantId+"/"+r.companyId;

async function directory(c:PoolClient,wanted:readonly {tenantId:string;companyId:string}[]|null) {
  return (await c.query<Recipient>(`
    SELECT co.tenant_id AS "tenantId",co.id AS "companyId",co.trade_name AS "companyName",t.name AS "organizationName"
    FROM organization.companies co JOIN tenancy.tenants t ON t.id=co.tenant_id AND t.status='ACTIVE'
    WHERE co.status='ACTIVE' AND ($1::jsonb IS NULL OR EXISTS (
      SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS target("tenantId" uuid,"companyId" uuid)
      WHERE target."tenantId"=co.tenant_id AND target."companyId"=co.id
    ))
    ORDER BY co.trade_name,t.name,co.tenant_id,co.id LIMIT $2
    `,[wanted?JSON.stringify(wanted):null,OFFER_CAMPAIGN_LIMIT+1])).rows;
}
async function buildPreview(c:PoolClient,draft:OfferCampaignDraft){
  const scope=canonicalAudience(draft), recipients=await directory(c,"recipients" in scope ? scope.recipients : null);
  if(recipients.length>OFFER_CAMPAIGN_LIMIT)throw new TargetedOfferRejection(409,"CAMPAIGN_AUDIENCE_LIMIT");
  if(!recipients.length || ("recipients" in scope && recipients.length!==scope.recipients.length))changed();
  const digest=hash({scope,offer:draft.offer,recipients});
  return OfferCampaignPreviewSchema.parse({digest,recipients});
}

export const CAMPAIGN_ROOT="/v1/platform/offer-campaigns/";
export const CAMPAIGN_ACTIONS=["directory","preview","publish","history","revoke","responses"] as const;
export type CampaignAction = (typeof CAMPAIGN_ACTIONS)[number];
export class GlobalOfferCampaigns {
  constructor(private readonly pool:Pool,private readonly policy:{lockTimeoutMs:number;statementTimeoutMs:number;maximumReauthenticationAgeMs:number},private readonly acceptancesEnabled=false) {}
  async execute(sessionId:string,action:CampaignAction,body:Record<string,unknown>){
    const c=await this.pool.connect();
    try{
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await c.query("SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)",[
        `${this.policy.lockTimeoutMs}ms`,`${this.policy.statementTimeoutMs}ms`,
      ]);
      const actor=await requireLicenseAdministrator(c,sessionId,this.policy.maximumReauthenticationAgeMs,CentralAdministrationOperation.TENANT_INITIALIZE);
      await c.query("SELECT set_config('app.targeted_offer_campaign','GLOBAL',true)");
      const result=await this.action(c,action,body,actor.user_id);
      await c.query("COMMIT");return result;
    }catch(error){
      await c.query("ROLLBACK").catch(()=>undefined);
      if((error as {code?:string})?.code==="40001")changed();
      throw error;
    }finally{c.release();}
  }
  private async action(c:PoolClient,action:CampaignAction,body:Record<string,unknown>,actor:string){
    if(action==="directory" || action==="history"){
      if(Object.keys(body).length)bad();
      if(action==="directory"){
        const entries=await directory(c,null);
        return OfferCampaignDirectorySchema.parse({recipients:entries.slice(0,OFFER_CAMPAIGN_LIMIT),hasMore:entries.length>OFFER_CAMPAIGN_LIMIT});
      }
      const rows=await c.query<Row>(`SELECT *,${state} FROM subscriptions.commercial_offer_campaigns ORDER BY published_at DESC,id DESC LIMIT 30`);
      return OfferCampaignHistorySchema.parse({campaigns:rows.rows.map(receipt)});
    }
    if(action==="preview"){
      const p=OfferCampaignDraftSchema.safeParse(body);if(!p.success)bad();
      return buildPreview(c,p.data);
    }
    if(action==="responses"){
      if(!this.acceptancesEnabled)throw new TargetedOfferRejection(404,"CAMPAIGN_RESPONSES_NOT_FOUND");
      const p=OfferCampaignRevokeSchema.safeParse(body);if(!p.success)bad();
      const rows=(await c.query<{name:string;organization:string;accepted_at:Date|null}>(`
        SELECT coalesce(co.trade_name,'Comercio inactivo · '||right(o.company_id::text,8)) AS name,
          coalesce(t.name,'Organización no disponible') AS organization,a.accepted_at
        FROM subscriptions.targeted_commercial_offers o
        LEFT JOIN organization.companies co ON co.id=o.company_id AND co.tenant_id=o.tenant_id
        LEFT JOIN tenancy.tenants t ON t.id=o.tenant_id
        LEFT JOIN subscriptions.commercial_offer_acceptances a ON a.tenant_id=o.tenant_id AND a.company_id=o.company_id AND a.offer_id=o.id
        WHERE o.campaign_id=$1 ORDER BY a.accepted_at NULLS LAST,name,o.id LIMIT $2`,[p.data.id,OFFER_CAMPAIGN_LIMIT])).rows;
      if(!rows.length)throw new TargetedOfferRejection(404,"CAMPAIGN_RESPONSES_NOT_FOUND");
      return OfferCampaignResponsesSchema.parse({campaignId:p.data.id,acceptedCount:rows.filter(r=>r.accepted_at!==null).length,
        recipients:rows.map(r=>({companyName:r.name,organizationName:r.organization,acceptedAt:r.accepted_at?.toISOString()??null}))});
    }
    if(action==="revoke"){
      const p=OfferCampaignRevokeSchema.safeParse(body);if(!p.success)bad();
      const found=await c.query<Row>(`UPDATE subscriptions.commercial_offer_campaigns
        SET revoked_at=statement_timestamp(),revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL RETURNING *,${state}`,[p.data.id,actor]);
      if(found.rows[0]){
        await c.query(`UPDATE subscriptions.targeted_commercial_offers SET revoked_at=statement_timestamp(),revoked_by=$2
          WHERE campaign_id=$1 AND revoked_at IS NULL`,[p.data.id,actor]);
        return receipt(found.rows[0]);
      }
      const existing=(await c.query<Row>(`SELECT *,${state} FROM subscriptions.commercial_offer_campaigns WHERE id=$1 AND revoked_at IS NOT NULL`,[p.data.id])).rows[0];
      if(!existing)throw new TargetedOfferRejection(404,"CAMPAIGN_NOT_FOUND");
      return receipt(existing);
    }
    const p=OfferCampaignPublishSchema.safeParse(body);if(!p.success)bad();
    return this.publish(c,p.data,actor);
  }
  private async publish(c:PoolClient,request:OfferCampaignPublish,actor:string){
    const digest=hash({audience:canonicalAudience(request),offer:request.offer,previewDigest:request.previewDigest});
    const old=(await c.query<Row>(`SELECT *,${state} FROM subscriptions.commercial_offer_campaigns WHERE id=$1`,[request.id])).rows[0];
    if(old){
      if(old.request_digest!==digest||old.published_by!==actor)changed();
      return receipt(old);
    }
    const preview=await buildPreview(c,request);
    if(preview.digest!==request.previewDigest)changed();
    const p=request.offer;
    const created=(await c.query<Row>(`
      INSERT INTO subscriptions.commercial_offer_campaigns(id,mode,title,request_digest,recipient_count,expires_at,published_by)
      SELECT $1,$2,$3,$4,$5,$6::timestamptz,$7
      WHERE $6::timestamptz >= statement_timestamp()+interval '1 minute'
        AND $6::timestamptz <= statement_timestamp()+interval '90 days'
      RETURNING *,${state}`,[request.id,request.audience.mode,p.title,digest,preview.recipients.length,p.expiresAt,actor])).rows[0];
    if(!created)throw new TargetedOfferRejection(400,"CAMPAIGN_EXPIRY_INVALID");
    const recipients=preview.recipients.map((r)=>({id:uuidV7(),tenant:r.tenantId,company:r.companyId}));
    const inserted=await c.query(`
      INSERT INTO subscriptions.targeted_commercial_offers(id,tenant_id,company_id,kind,title,terms,discount_percent,expires_at,published_by,campaign_id,published_at)
      SELECT r.id,r.tenant,r.company,$1,$2,$3,$4,$5,$6,$7,$8
      FROM jsonb_to_recordset($9::jsonb) AS r(id uuid,tenant uuid,company uuid)`,
      [p.kind,p.title,p.terms,p.discountPercent,p.expiresAt,actor,request.id,created.published_at,JSON.stringify(recipients)]);
    if(inserted.rowCount!==preview.recipients.length)throw Error("CAMPAIGN_RECIPIENT_COUNT_MISMATCH");
    return receipt(created);
  }
}

export async function businessOfferAlerts(c:PoolClient,session:AuthenticatedBusinessSession,action:"list"|"ack"|"accept",body:Record<string,unknown>,acceptancesEnabled=false,renewalCollectionEnabled=false){
  if(action==="list" && Object.keys(body).length)bad();
  if(action==="accept"&&!acceptancesEnabled)throw new TargetedOfferRejection(404,"OFFER_ACCEPTANCE_NOT_FOUND");
  await c.query("SELECT set_config('app.targeted_offer_reader',$1,true),set_config('app.targeted_offer_writer','',true),set_config('app.targeted_offer_campaign','',true)",[session.membershipId]);
  if(action!=="list"){
    const input=OfferAlertAcknowledgeSchema.safeParse(body);if(!input.success)bad();
    const id=input.data.id;
    if(action==="accept"){
      const candidate=(await c.query<{campaign_id:string}>(`SELECT o.campaign_id FROM subscriptions.targeted_commercial_offers o
        WHERE o.id=$1 AND o.tenant_id=$2 AND o.campaign_id IS NOT NULL`,[id,session.tenantId])).rows[0];
      if(!candidate)throw new TargetedOfferRejection(404,"OFFER_ACCEPTANCE_NOT_FOUND");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["offer-acceptance:"+candidate.campaign_id]);
      const inserted=await c.query(`INSERT INTO subscriptions.commercial_offer_acceptances(tenant_id,company_id,offer_id,membership_id,accepted_by)
        SELECT o.tenant_id,o.company_id,o.id,$3,$4 FROM subscriptions.targeted_commercial_offers o
        JOIN organization.companies co ON co.id=o.company_id AND co.tenant_id=o.tenant_id AND co.status='ACTIVE'
        WHERE o.id=$1 AND o.tenant_id=$2 AND o.campaign_id=$5 AND o.revoked_at IS NULL AND o.expires_at>statement_timestamp()
        ON CONFLICT DO NOTHING`,[id,session.tenantId,session.membershipId,session.userId,candidate.campaign_id]);
      if(inserted.rowCount!==1&&(await c.query(
        "SELECT 1 FROM subscriptions.commercial_offer_acceptances WHERE offer_id=$1 AND tenant_id=$2",[id,session.tenantId])).rowCount!==1){
        throw new TargetedOfferRejection(409,"OFFER_ACCEPTANCE_NOT_ACTIVE");
      }
    }
    await c.query(`INSERT INTO subscriptions.commercial_offer_alert_reads(tenant_id,membership_id,offer_id)
      SELECT o.tenant_id,$2,o.id FROM subscriptions.targeted_commercial_offers o
      JOIN organization.companies co ON co.id=o.company_id AND co.tenant_id=o.tenant_id AND co.status='ACTIVE'
      WHERE o.tenant_id=$1 AND o.id=$3 AND o.revoked_at IS NULL AND o.expires_at>statement_timestamp()
      ON CONFLICT DO NOTHING`,[session.tenantId,session.membershipId,id]);
  }
  const active="(o.revoked_at IS NULL AND o.expires_at>statement_timestamp())";
  const acceptanceFields=acceptancesEnabled?",o.campaign_id,r.accepted_at":"";
  const settlementField=renewalCollectionEnabled?`,(
    SELECT max(st.settled_at) FROM subscriptions.subscription_renewal_collections rc
    JOIN subscriptions.subscription_renewal_settlements st ON st.quote_id=rc.quote_id
    WHERE rc.tenant_id=o.tenant_id AND rc.company_id=o.company_id AND rc.offer_id=o.id
  ) AS renewal_applied_at`:"";
  const acceptanceJoin=acceptancesEnabled?`LEFT JOIN subscriptions.commercial_offer_acceptances r ON
      r.offer_id=o.id AND r.tenant_id=o.tenant_id AND r.company_id=o.company_id`:"";
  const rows=(await c.query(`
    SELECT o.id,co.trade_name AS name,o.kind,o.title,o.terms,o.discount_percent,o.published_at,o.expires_at,
      CASE WHEN o.revoked_at IS NOT NULL THEN 'REVOKED' WHEN o.expires_at<=statement_timestamp() THEN 'EXPIRED' ELSE 'ACTIVE' END AS status,
      (a.offer_id IS NULL AND ${active}) AS unread,
      (count(*) FILTER (WHERE a.offer_id IS NULL AND ${active}) OVER())::int AS unread_count${acceptanceFields}${settlementField}
    FROM subscriptions.targeted_commercial_offers o
    JOIN organization.companies co ON co.id=o.company_id AND co.tenant_id=o.tenant_id AND co.status='ACTIVE'
    LEFT JOIN subscriptions.commercial_offer_alert_reads a ON a.offer_id=o.id AND a.tenant_id=o.tenant_id AND a.membership_id=$2
    ${acceptanceJoin}
    WHERE o.tenant_id=$1 AND (${active}${acceptancesEnabled?" OR r.accepted_at IS NOT NULL":""})
    ORDER BY unread DESC,${active} DESC,o.published_at DESC,o.id DESC LIMIT 50`,[session.tenantId,session.membershipId])).rows;
  return OfferAlertsSchema.parse({unreadCount:rows[0]?.unread_count??0,offers:rows.map(r=>({
    id:r.id,companyName:r.name,kind:r.kind,title:r.title,terms:r.terms,discountPercent:r.discount_percent,status:r.status,
    publishedAt:r.published_at.toISOString(),expiresAt:r.expires_at.toISOString(),unread:r.unread,
    ...(renewalCollectionEnabled?{renewalAppliedAt:r.renewal_applied_at?.toISOString()??null}:{}),
    ...(acceptancesEnabled?{canAccept:r.campaign_id!==null&&r.status==="ACTIVE"&&r.accepted_at===null,acceptedAt:r.accepted_at?.toISOString()??null}:{}),
  }))});
}
