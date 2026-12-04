export * from "./authorization/index.js";
export * from "./session/index.js";

export { InitializeTenant } from "./onboarding/initialize-tenant.js";

export {
  applyVerifiedDestinationSnapshot,
  CashierDestinationSchema,
  DestinationSnapshotSchema,
  MerchantDestinationCommands,
  MerchantDestinationDraftSchema,
  visibleCompanyDestination,
  visibleCompanyDestinations,
  type CashierDestination,
  type DestinationMutationEvent,
  type DestinationMutationStore,
  type DestinationMutationTransaction,
  type DestinationProjectionScope,
  type DestinationProjectionState,
  type DestinationSnapshot,
  type MerchantDestinationRevision,
} from "@pos-platform/domain";
