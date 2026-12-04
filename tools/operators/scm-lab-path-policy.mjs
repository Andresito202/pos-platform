#!/usr/bin/env node
/**
 * Path policy for SCM laboratory certification only.
 * Lab roots are allowed here and rejected by commercial preflight.
 * Never marks commercial_ready true.
 */
import { win32 } from "node:path";

// Lowercase of CamachoPosScmLab is camachoposscmlab (Pos+Scm → posscm).
const LAB_ROOT = /^[a-z]:\\camachoposscmlab\\[0-9a-f]{32}$/i;
const AUTHORIZED_BRANCH =
  /^(main|feat\/p0-windows-login-install-readiness|cursor\/scm-lab-certification-[a-z0-9._-]+-0dad)$/;

export function windowsPathKey(path) {
  return win32.normalize(path).toLowerCase();
}

export function isAbsoluteWindowsPath(value) {
  return typeof value === "string" &&
    /^[a-z]:\\/i.test(value) &&
    win32.isAbsolute(value) &&
    win32.normalize(value) === value &&
    !value.slice(2).includes(":");
}

/** True only for C:\CamachoPosScmLab\<32hex>\... managed lab files. */
export function isCamachoScmLabManagedPath(value) {
  if (!isAbsoluteWindowsPath(value)) return false;
  const parts = value.toLowerCase().split("\\");
  if (parts.length < 4) return false;
  const root = `${parts[0]}\\${parts[1]}\\${parts[2]}`;
  if (!LAB_ROOT.test(root)) return false;
  // Keep the same non-commercial segment denylist as commercial preflight,
  // except the lab root segment which is required here.
  const forbidden = new Set([".lab-state", "lab-data", "design-review-runtime", "preprod"]);
  return !parts.some((segment) => forbidden.has(segment));
}

export function assertCamachoScmLabManagedPath(value, code = "SCM_LAB_PATH_REJECTED") {
  if (!isCamachoScmLabManagedPath(value)) throw new Error(code);
}

export function isAuthorizedScmLabBranch(branch) {
  return typeof branch === "string" && AUTHORIZED_BRANCH.test(branch.trim());
}

export function assertAuthorizedScmLabBranch(branch) {
  if (!isAuthorizedScmLabBranch(branch)) throw new Error("SCM_LAB_BRANCH_REJECTED");
}

export const SCM_LAB_COMMERCIAL_GATE = "SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN";
