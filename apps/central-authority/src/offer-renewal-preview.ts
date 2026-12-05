import {
  LicenseOfferV2Schema, OfferAlertAcknowledgeSchema, OfferRenewalPreviewSchema,
  addLicenseCalendarMonths, OfferRenewalReservationSchema,
  previewLicenseOffer, type OfferRenewalPreview,
} from "@pos-platform/contracts";
import type { PoolClient } from "@pos-platform/database-postgres";
import type { AuthenticatedBusinessSession } from "./business-browser-session-authority.js";
import { TargetedOfferRejection } from "./targeted-commercial-offers.js";

export function baseRenewalDiscount(baseMinor:number, regularMinor:number, percent:5|10|15) {
  if (!Number.isSafeInteger(baseMinor) || !Number.isSafeInteger(regularMinor) ||
    baseMinor<=0 || regularMinor<baseMinor) return null;
  // Round down in COP cents. Extras and support retain their signed price.
  const discountMinor = Number(BigInt(baseMinor)*BigInt(percent)/100n);
  return discountMinor>0 ? {regularMinor,discountMinor,estimatedTotalMinor:regularMinor-discountMinor} : null;
}

/** Read-only estimate of repeating the same configuration and tariff as the
 * original fulfilled quote. This endpoint cannot write quotes or payments. */
export async function previewOfferRenewal(c:PoolClient, session:AuthenticatedBusinessSession,
  body:Record<string,unknown>, policyReferences:readonly string[]):Promise<OfferRenewalPreview> {
  return (await resolveOfferRenewal(c,session,body,policyReferences,false)).result;
}

async function resolveOfferRenewal(c:PoolClient, session:AuthenticatedBusinessSession, body:Record<string,unknown>,
  policyReferences:readonly string[], lockOffer:boolean) {
  type Rejected = {result:Extract<OfferRenewalPreview,{status:"REVIEW_REQUIRED"|"NO_ELIGIBLE_LICENSE"}>};
  const review:Rejected={result:{status:"REVIEW_REQUIRED"}}, missing:Rejected={result:{status:"NO_ELIGIBLE_LICENSE"}};
  const input=OfferAlertAcknowledgeSchema.safeParse(body);
  if(!input.success)throw new TargetedOfferRejection(400,"OFFER_RENEWAL_PREVIEW_INVALID");
  await c.query("SELECT set_config('app.targeted_offer_reader',$1,true),set_config('app.targeted_offer_writer','',true),set_config('app.targeted_offer_campaign','',true)",[session.membershipId]);
  if(lockOffer) {
    const candidate=(await c.query<{campaign_id:string}>(`SELECT campaign_id FROM subscriptions.targeted_commercial_offers
      WHERE id=$1 AND tenant_id=$2 AND campaign_id IS NOT NULL`,[input.data.id,session.tenantId])).rows[0];
    if(!candidate)throw new TargetedOfferRejection(404,"OFFER_RENEWAL_PREVIEW_NOT_FOUND");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["offer-acceptance:"+candidate.campaign_id]);
  }
  const offer=(await c.query<{company_id:string;discount_percent:5|10|15;expires_at:Date;revoked_at:Date|null;kind:string;observed_at:Date}>(`
    SELECT o.company_id,o.discount_percent,o.expires_at,o.revoked_at,o.kind,statement_timestamp() AS observed_at
    FROM subscriptions.targeted_commercial_offers o
    JOIN subscriptions.commercial_offer_acceptances a ON (a.tenant_id,a.company_id,a.offer_id)=(o.tenant_id,o.company_id,o.id)
    JOIN organization.companies co ON co.tenant_id=o.tenant_id AND co.id=o.company_id AND co.status='ACTIVE'
    WHERE o.id=$1 AND o.tenant_id=$2 AND o.campaign_id IS NOT NULL`,[input.data.id,session.tenantId])).rows[0];
  if(!offer)throw new TargetedOfferRejection(404,"OFFER_RENEWAL_PREVIEW_NOT_FOUND");
  if(offer.kind!=="EARLY_PAYMENT" || offer.revoked_at || offer.expires_at<=offer.observed_at)return review;
  const licenses=(await c.query(`
    SELECT l.id AS license_id,q.id AS original_quote_id,q.pricing_snapshot,q.plan_id,q.plan_version,q.total_minor,q.additional_registers,l.expires_at,
      least($4::timestamptz,((l.expires_at AT TIME ZONE 'America/Bogota')::date+1)::timestamp AT TIME ZONE 'America/Bogota') AS deadline,
      statement_timestamp() AS observed_at
    FROM licensing.licenses l
    JOIN payments.payments p ON l.commercial_reference='SUBSCRIPTION_PAYMENT:'||p.id::text AND p.status='CONFIRMED'
    JOIN payments.payment_groups g ON g.id=p.payment_group_id AND g.collection_subject_type='SUBSCRIPTION_QUOTE'
    JOIN subscriptions.license_quotes q ON q.id=g.collection_subject_id AND q.tenant_id=l.tenant_id AND q.plan_id=l.plan_id
    WHERE l.tenant_id=$1 AND q.company_id=$2 AND l.deployment_mode='HYBRID'
      AND l.contract_status IN ('ACTIVE','PAST_DUE') AND l.not_before<=statement_timestamp()
      AND l.expires_at IS NOT NULL AND l.policy_version=ANY($3::text[])
      AND q.terms_snapshot->>'policy_reference'=l.policy_version
      AND q.terms_snapshot->>'service_until' IS NOT NULL
      AND q.currency_code='COP' AND q.currency_exponent=2
      AND p.tenant_id=q.merchant_tenant_id AND p.company_id=q.merchant_company_id
      AND g.tenant_id=p.tenant_id AND g.company_id=p.company_id
      AND p.currency_code=q.currency_code AND p.confirmed_at<=q.expires_at
      AND p.confirmed_amount=p.expected_amount AND p.confirmed_amount=q.total_minor::numeric/100
      AND ((l.expires_at AT TIME ZONE 'America/Bogota')::date+1)::timestamp AT TIME ZONE 'America/Bogota'>statement_timestamp()
    ORDER BY l.id LIMIT 2${lockOffer?" FOR SHARE OF l,p":""}`,[session.tenantId,offer.company_id,policyReferences,offer.expires_at])).rows;
  if(!licenses.length)return missing;
  if(licenses.length!==1)return review; // Never pick between multiple paid licenses.
  const current=licenses[0]!;
  if(current.observed_at>=current.deadline)return review;
  const original = LicenseOfferV2Schema.safeParse(current.pricing_snapshot.offer);
  if(!original.success || original.data.id!==current.plan_id || original.data.billing_model==="PERPETUAL")return review;
  let amounts;
  try {
    const pricing=previewLicenseOffer(original.data,current.pricing_snapshot.selection,Number(current.plan_version));
    if(pricing.subtotal_minor!==Number(current.total_minor) || pricing.additional_registers!==current.additional_registers)
      return review;
    amounts=baseRenewalDiscount(pricing.base_minor,pricing.subtotal_minor,offer.discount_percent);
  } catch { return review; }
  if(!amounts)return review;
  const result:Extract<OfferRenewalPreview,{status:"PREVIEW"}>={status:"PREVIEW",planName:original.data.name,billingModel:original.data.billing_model,
    currency:"COP",dueAt:current.expires_at.toISOString(),eligibleUntilExclusive:current.deadline.toISOString(),...amounts};
  OfferRenewalPreviewSchema.parse(result);
  return {result,offerId:input.data.id,companyId:offer.company_id,licenseId:String(current.license_id),originalQuoteId:String(current.original_quote_id),
    periodEnd:addLicenseCalendarMonths(result.dueAt,original.data.billing_model==="MONTHLY"?1:12)};
}

export async function reserveOfferRenewal(c:PoolClient,session:AuthenticatedBusinessSession,body:Record<string,unknown>,
  policyReferences:readonly string[],renewalCollectionEnabled=false) {
  const offer=await resolveOfferRenewal(c,session,body,policyReferences,true);
  if(!("licenseId" in offer)||offer.result.status!=="PREVIEW")throw new TargetedOfferRejection(409,"OFFER_RENEWAL_NOT_ELIGIBLE");
  if(renewalCollectionEnabled&&(await c.query(`SELECT 1 FROM subscriptions.subscription_renewal_collections rc
      JOIN subscriptions.subscription_renewal_settlements st ON st.quote_id=rc.quote_id
      WHERE rc.tenant_id=$1 AND rc.company_id=$2 AND rc.offer_id=$3`,[session.tenantId,offer.companyId,offer.offerId])).rowCount)
    throw new TargetedOfferRejection(409,"OFFER_ALREADY_APPLIED");
  const r=offer.result;
  const key=[session.tenantId,offer.licenseId,r.dueAt];
  // The trigger arbitrates competing live offers under a license-scoped lock.
  // A retry of this offer always reads the existing immutable reservation.
  try { await c.query(`INSERT INTO subscriptions.subscription_renewal_reservations
    (tenant_id,license_id,period_start,company_id,offer_id,original_quote_id,period_end,eligible_until,regular_minor,discount_minor)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (tenant_id,license_id,period_start,offer_id) DO NOTHING`,
    [...key,offer.companyId,offer.offerId,offer.originalQuoteId,offer.periodEnd,r.eligibleUntilExclusive,r.regularMinor,r.discountMinor]);
  } catch(error) {
    if((error as {code?:string})?.code==="P4801")throw new TargetedOfferRejection(409,"OFFER_RENEWAL_PERIOD_RESERVED");
    throw error;
  }
  const prior=(await c.query(`SELECT offer_id,company_id,period_start,period_end,eligible_until,regular_minor,discount_minor
    FROM subscriptions.subscription_renewal_reservations WHERE tenant_id=$1 AND license_id=$2 AND period_start=$3 AND offer_id=$4`,[...key,offer.offerId])).rows[0];
  if(!prior||prior.offer_id!==offer.offerId||prior.company_id!==offer.companyId)
    throw new TargetedOfferRejection(409,"OFFER_RENEWAL_PERIOD_RESERVED");
  const regularMinor=Number(prior.regular_minor),discountMinor=Number(prior.discount_minor);
  return OfferRenewalReservationSchema.parse({status:"RESERVED",paymentStatus:"NOT_REQUESTED",licenseId:offer.licenseId,offerId:offer.offerId,periodStart:prior.period_start.toISOString(),
    periodEnd:prior.period_end.toISOString(),eligibleUntilExclusive:prior.eligible_until.toISOString(),
    regularMinor,discountMinor,totalMinor:regularMinor-discountMinor});
}
