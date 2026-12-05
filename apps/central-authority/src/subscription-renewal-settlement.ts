import { createHash } from "node:crypto";
import { canonicalSessionTrustJson, type SubscriptionQuoteRequest } from "@pos-platform/contracts";
import type { PoolClient } from "@pos-platform/database-postgres";

const latestLock=(licenseId:string)=>"license-capacity:"+licenseId;

export async function loadRenewalForCollection(c:PoolClient,request:SubscriptionQuoteRequest) {
  const input=request.renewal;
  if(!input)return null;
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[latestLock(input.license_id)]);
  await c.query("SELECT set_config('app.targeted_offer_campaign','GLOBAL',true),set_config('app.tenant_id',$1,true)",[request.tenant_id]);
  const row=(await c.query(`
    SELECT r.period_start,r.period_end,r.eligible_until,r.regular_minor,r.discount_minor,
      q.plan_id,q.plan_version,q.pricing_snapshot,q.terms_snapshot,q.entitlements_snapshot
    FROM subscriptions.subscription_renewal_reservations r
    JOIN licensing.licenses l ON l.id=r.license_id AND l.tenant_id=r.tenant_id AND l.expires_at=r.period_start
      AND l.deployment_mode='HYBRID' AND l.contract_status IN ('ACTIVE','PAST_DUE')
    JOIN subscriptions.license_quotes q ON q.id=r.original_quote_id AND q.tenant_id=r.tenant_id AND q.company_id=r.company_id
    JOIN subscriptions.targeted_commercial_offers o ON o.id=r.offer_id AND o.tenant_id=r.tenant_id AND o.company_id=r.company_id
    WHERE r.tenant_id=$1 AND r.company_id=$2 AND r.license_id=$3 AND r.offer_id=$4
      AND r.eligible_until>statement_timestamp() AND o.revoked_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM subscriptions.subscription_renewal_collections rc
        JOIN subscriptions.subscription_renewal_settlements st ON st.quote_id=rc.quote_id
        WHERE rc.tenant_id=r.tenant_id AND rc.company_id=r.company_id AND rc.offer_id=r.offer_id)
    FOR SHARE OF l`,[request.tenant_id,request.company_id,input.license_id,input.offer_id])).rows[0];
  if(!row||row.plan_id!==request.plan_id||Number(row.plan_version)!==request.plan_version||
      canonicalSessionTrustJson(row.pricing_snapshot.selection)!==canonicalSessionTrustJson(request.selection))
    throw Error("SUBSCRIPTION_RENEWAL_RESERVATION_REQUIRED");
  return {...row,licenseId:input.license_id,offerId:input.offer_id};
}

export async function settleManualRenewal(c:PoolClient,input:{quoteId:string;paymentId:string;depositAt:string;bankReference:string}) {
  const source=(await c.query(`SELECT tenant_id,license_id FROM subscriptions.subscription_renewal_collections WHERE quote_id=$1`,[input.quoteId])).rows[0];
  if(!source)throw Error("SUBSCRIPTION_RENEWAL_BINDING_REQUIRED");
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[latestLock(source.license_id)]);
  await c.query("SELECT set_config('app.targeted_offer_campaign','GLOBAL',true),set_config('app.tenant_id',$1,true)",[source.tenant_id]);
  const current=(await c.query(`
    SELECT r.period_start,r.period_end,r.eligible_until,o.campaign_id,q.merchant_tenant_id,q.merchant_company_id
    FROM subscriptions.subscription_renewal_collections rc
    JOIN subscriptions.subscription_renewal_reservations r ON (r.tenant_id,r.license_id,r.period_start,r.offer_id)=(rc.tenant_id,rc.license_id,rc.period_start,rc.offer_id)
    JOIN subscriptions.targeted_commercial_offers o ON o.id=r.offer_id AND o.tenant_id=r.tenant_id AND o.company_id=r.company_id
    JOIN subscriptions.license_quotes q ON q.id=rc.quote_id AND q.tenant_id=rc.tenant_id AND q.company_id=rc.company_id
    JOIN payments.payment_groups g ON g.collection_subject_id=q.id AND g.collection_subject_type='SUBSCRIPTION_QUOTE'
    JOIN payments.payments p ON p.id=$2 AND p.payment_group_id=g.id AND p.status='CONFIRMED'
    JOIN payments.payment_attempts a ON a.payment_id=p.id AND a.status='CONFIRMED' AND a.amount=p.confirmed_amount
      AND a.evidence_snapshot->>'source'='BANK_MANUAL_VERIFIED' AND a.evidence_snapshot->>'quoteId'=q.id::text
      AND a.evidence_snapshot->>'quoteChecksum'=q.quote_checksum AND a.evidence_snapshot->>'providerReference'=q.provider_reference
    WHERE rc.quote_id=$1 AND p.tenant_id=q.merchant_tenant_id AND p.company_id=q.merchant_company_id
      AND p.confirmed_amount=p.expected_amount AND p.confirmed_amount=(r.regular_minor-r.discount_minor)::numeric/100
      AND p.currency_code='COP' AND q.currency_code='COP' AND q.currency_exponent=2
      AND p.confirmed_at<=q.expires_at AND $3::timestamptz>=q.created_at AND $3::timestamptz<r.eligible_until
      AND (o.revoked_at IS NULL OR $3::timestamptz<o.revoked_at)`,[input.quoteId,input.paymentId,input.depositAt])).rows[0];
  if(!current)throw Error("SUBSCRIPTION_RENEWAL_PAYMENT_NOT_ELIGIBLE");
  const live=(await c.query(`SELECT 1 FROM licensing.license_activations WHERE license_id=$1 AND tenant_id=$2
    AND activation_status='ACTIVE' AND canonical_payload->>'mode'='HYBRID' LIMIT 1 FOR SHARE`,[source.license_id,source.tenant_id])).rowCount;
  if(live!==1)throw Error("SUBSCRIPTION_RENEWAL_ACTIVE_REGISTER_REQUIRED");
  // The commercial bank account is the authority. Keep the fingerprint
  // normalized and unique so that one deposit cannot renew two licenses.
  const fingerprint=createHash("sha256").update(canonicalSessionTrustJson({
    merchantTenantId:current.merchant_tenant_id,merchantCompanyId:current.merchant_company_id,
    reference:input.bankReference.normalize("NFKC").trim().toLocaleUpperCase("es-CO"),
  })).digest("hex");
  await c.query(`INSERT INTO subscriptions.subscription_renewal_settlements(quote_id,payment_id,bank_transfer_fingerprint) VALUES($1,$2,$3)`,
    [input.quoteId,input.paymentId,fingerprint]);
  const updated=await c.query(`UPDATE licensing.licenses SET expires_at=$4,contract_status='ACTIVE',
    updated_at=clock_timestamp(),version=version+1 WHERE id=$1 AND tenant_id=$2 AND expires_at=$3
      AND deployment_mode='HYBRID' AND contract_status IN ('ACTIVE','PAST_DUE')`,
    [source.license_id,source.tenant_id,current.period_start,current.period_end]);
  if(updated.rowCount!==1)throw Error("SUBSCRIPTION_RENEWAL_PERIOD_CHANGED");
  return String(source.license_id);
}
