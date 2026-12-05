import { z } from "zod";
import { UuidSchema } from "./primitives.js";
import { TargetedOfferPublishSchema, TargetedOfferRowSchema, TargetedOfferScopeSchema } from "./targeted-commercial-offers.js";

export const OFFER_CAMPAIGN_LIMIT = 250;
export const OfferCampaignAudienceSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("ONE"), recipient: TargetedOfferScopeSchema }).strict(),
  z.object({ mode: z.literal("SELECTED"), recipients: z.array(TargetedOfferScopeSchema).min(2).max(OFFER_CAMPAIGN_LIMIT)
    .refine((rows) => new Set(rows.map((r) => `${r.tenantId}/${r.companyId}`)).size === rows.length) }).strict(),
  z.object({ mode: z.literal("ALL") }).strict(),
]);
const terms = TargetedOfferPublishSchema.omit({ tenantId:true,companyId:true,id:true });
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const campaignId = UuidSchema.refine((id) => id[14] === "7");
export const OfferCampaignDraftSchema = z.object({ audience:OfferCampaignAudienceSchema, offer:terms }).strict();
export const OfferCampaignPublishSchema = OfferCampaignDraftSchema.extend({
  id:campaignId, previewDigest:digest, confirm:z.literal(true),
}).strict();
const RecipientSchema = TargetedOfferScopeSchema.extend({ companyName:z.string().min(1),organizationName:z.string().min(1) });
export const OfferCampaignDirectorySchema = z.object({
  recipients:z.array(RecipientSchema).max(OFFER_CAMPAIGN_LIMIT), hasMore:z.boolean(),
}).strict();
export const OfferCampaignPreviewSchema = z.object({
  recipients:z.array(RecipientSchema).min(1).max(OFFER_CAMPAIGN_LIMIT), digest,
}).strict();
export const OfferCampaignRevokeSchema = z.object({ id:campaignId }).strict();
export const OfferCampaignReceiptSchema = z.object({
  id:campaignId, mode:z.enum(["ONE","SELECTED","ALL"]), title:z.string(), recipientCount:z.number().int().min(1).max(OFFER_CAMPAIGN_LIMIT),
  publishedAt:z.string().datetime(), expiresAt:z.string().datetime(), status:z.enum(["ACTIVE","EXPIRED","REVOKED"]),
}).strict();
export const OfferCampaignHistorySchema = z.object({ campaigns:z.array(OfferCampaignReceiptSchema).max(30) }).strict();
export const OfferAlertAcknowledgeSchema = z.object({ id:campaignId }).strict();
export const OfferAlertsSchema = z.object({
  offers:z.array(TargetedOfferRowSchema.extend({ unread:z.boolean(), canAccept:z.boolean().optional(), acceptedAt:z.string().datetime().nullable().optional(), renewalAppliedAt:z.string().datetime().nullable().optional() })).max(50),
  unreadCount:z.number().int().nonnegative(),
}).strict();
export type OfferCampaignDraft = z.infer<typeof OfferCampaignDraftSchema>;
export type OfferCampaignPublish = z.infer<typeof OfferCampaignPublishSchema>;
export const OfferCampaignResponsesSchema = z.object({
  campaignId, acceptedCount:z.number().int().nonnegative(),
  recipients:z.array(z.object({ companyName:z.string(), organizationName:z.string(), acceptedAt:z.string().datetime().nullable() }).strict()).max(OFFER_CAMPAIGN_LIMIT),
}).strict();

const renewalMinor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const OfferRenewalPreviewSchema = z.discriminatedUnion("status",[
  z.object({status:z.literal("NO_ELIGIBLE_LICENSE")}).strict(),
  z.object({status:z.literal("REVIEW_REQUIRED")}).strict(),
  z.object({status:z.literal("PREVIEW"),planName:z.string().min(1),
    billingModel:z.enum(["MONTHLY","ANNUAL"]),currency:z.literal("COP"),
    dueAt:z.string().datetime(),eligibleUntilExclusive:z.string().datetime(),
    regularMinor:renewalMinor,discountMinor:renewalMinor,estimatedTotalMinor:renewalMinor}).strict(),
]);
export type OfferRenewalPreview = z.infer<typeof OfferRenewalPreviewSchema>;

export const OfferRenewalReservationSchema = z.object({
  status:z.literal("RESERVED"),
  licenseId:UuidSchema,
  offerId:campaignId,
  periodStart:z.string().datetime(),
  periodEnd:z.string().datetime(),
  eligibleUntilExclusive:z.string().datetime(),
  regularMinor:renewalMinor,
  discountMinor:renewalMinor,
  totalMinor:renewalMinor,
  paymentStatus:z.literal("NOT_REQUESTED"),
}).strict();
export type OfferRenewalReservation = z.infer<typeof OfferRenewalReservationSchema>;
