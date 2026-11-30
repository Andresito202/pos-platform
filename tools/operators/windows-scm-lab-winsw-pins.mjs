#!/usr/bin/env node
/**
 * Canonical lab-only WinSW Authenticode pins for LOCAL-04 / SCM physical lab.
 * Commercial Authenticode remains out of scope (RT-009-B).
 *
 * Renewed 2026-11-30 after CN=Camacho POS SCM LAB ONLY expired (NotAfter 2026-11-13)
 * without a prior timestamp. Replacement is lab-only self-signed + DigiCert timestamp.
 */
export const SCM_LAB_WINSW_SIGNER_THUMBPRINT =
  "B87995347CF31A7741E77A25A33BE40222D04428";
export const SCM_LAB_WINSW_SIGNED_SHA256 =
  "B265220E2FF75D8237E6995F1D7973D415327F046CA7BB4F1974A77EF88EBB91";

/** Operators that must embed the same thumbprint (and hash where applicable). */
export const SCM_LAB_WINSW_PIN_FILES = Object.freeze([
  {
    file: "windows-scm-lab-provision.ps1",
    requiresHash: true,
    requiresThumbprint: true,
    requiresValidStatus: true,
  },
  {
    file: "windows-scm-lab-gate.ps1",
    requiresHash: false,
    requiresThumbprint: true,
    requiresValidStatus: true,
  },
  {
    file: "windows-scm-five-stage.ps1",
    requiresHash: false,
    requiresThumbprint: true,
    requiresValidStatus: true,
  },
  {
    file: "windows-scm-physical-one-shot.ps1",
    requiresHash: false,
    requiresThumbprint: false,
    requiresValidStatus: true,
  },
]);
