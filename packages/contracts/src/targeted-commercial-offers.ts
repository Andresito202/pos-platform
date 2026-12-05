import { z } from "zod";
import { UuidSchema } from "./primitives.js";

export const TARGETED_OFFER_GLOBAL_PREFIX = "/v1/platform/targeted-offers/";
export const TARGETED_OFFER_GLOBAL_ROUTES: readonly string[] =
  ["list", "publish", "revoke"].map((action) => TARGETED_OFFER_GLOBAL_PREFIX + action);

export const TargetedOfferScopeSchema = z.object({ tenantId: UuidSchema, companyId: UuidSchema }).strict();
const OfferIdSchema = UuidSchema.refine((id) => id[14] === "7");
export const TargetedOfferPublishSchema = TargetedOfferScopeSchema.extend({
  id: OfferIdSchema,
  kind: z.enum(["EARLY_PAYMENT", "SPECIAL_OFFER"]),
  discountPercent: z.union([z.literal(5), z.literal(10), z.literal(15)]),
  title: z.string().trim().min(3).max(100),
  terms: z.string().trim().min(8).max(1200),
  expiresAt: z.string().datetime(),
}).strict();
export const TargetedOfferRevokeSchema = TargetedOfferScopeSchema.extend({ id: OfferIdSchema }).strict();
export const TargetedOfferRowSchema = TargetedOfferPublishSchema.omit({ tenantId: true, companyId: true }).extend({
  companyName: z.string().min(1),
  status: z.enum(["ACTIVE", "EXPIRED", "REVOKED"]),
  publishedAt: z.string().datetime(),
}).strict();
export const TargetedOffersListSchema = z.object({ offers: z.array(TargetedOfferRowSchema).max(50) }).strict();
export const TargetedOfferGlobalListSchema = TargetedOffersListSchema.extend({ companyName: z.string().min(1) });
export type TargetedOfferScope = z.infer<typeof TargetedOfferScopeSchema>;
export type TargetedOfferPublish = z.infer<typeof TargetedOfferPublishSchema>;
export type TargetedOfferRow = z.infer<typeof TargetedOfferRowSchema>;
