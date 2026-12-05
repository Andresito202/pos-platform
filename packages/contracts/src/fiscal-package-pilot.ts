import * as z from "zod";
import { UuidSchema } from "./primitives.js";

const externalId = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/);
const taxId = z.string().regex(/^[0-9]{5,15}$/);
const instant = z.iso.datetime();
export const FiscalPackagePilotScopeSchema = z.strictObject({tenantId: UuidSchema, companyId: UuidSchema});
export const FiscalPackagePilotIntakeSchema = FiscalPackagePilotScopeSchema.extend({
  taxId, orderId: externalId, paymentReference: externalId,
  sku: z.string().regex(/^[A-Z0-9][A-Z0-9._-]{0,79}$/),
  currency: z.literal("COP"), amountMinor: z.number().int().safe().positive(),
  paidAt: instant, environment: z.literal("SANDBOX"),
});
export const FiscalPackagePilotLookupSchema = FiscalPackagePilotScopeSchema.extend({orderId: externalId});
const operation = FiscalPackagePilotLookupSchema.extend({expectedVersion: z.number().int().positive().max(2_147_483_646)});
export const FiscalPackagePilotEnableSchema = operation.extend({
  providerReference: z.string().regex(/^[A-Za-z0-9._:/-]{1,120}$/),
  confirmedTaxId: taxId,
  startsAt: instant, expiresAt: instant, certificateExpiresAt: instant,
  evidence: z.literal("FACTUS_PARTNER_PANEL"),
});
export const FiscalPackagePilotSuspendSchema = operation.extend({
  reason: z.enum(["CUSTOMER_REQUEST", "REVIEW_REQUIRED"]),
});
export const FiscalPackagePilotStatusSchema = z.strictObject({
  orderId: externalId, state: z.enum(["AWAITING_PROVIDER","ENABLED","SUSPENDED","EXPIRED"]),
  documents: z.number().int().positive(), version: z.number().int().positive(),
  expiresAt: instant.nullable(),
  certificateExpiresAt: instant.nullable().optional(),
});
