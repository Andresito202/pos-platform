import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertAuthorizedScmLabBranch,
  assertCamachoScmLabManagedPath,
  isAuthorizedScmLabBranch,
  isCamachoScmLabManagedPath,
  SCM_LAB_COMMERCIAL_GATE,
} from "./scm-lab-path-policy.mjs";

describe("SCM lab path / branch policy", () => {
  it("accepts only CamachoPosScmLab/<32hex>/… managed paths", () => {
    const ok = String.raw`C:\CamachoPosScmLab\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\desktop\desktop-provision.json`;
    assert.equal(isCamachoScmLabManagedPath(ok), true);
    assert.doesNotThrow(() => assertCamachoScmLabManagedPath(ok));
  });

  it("rejects commercial ProgramData and forbidden lab segments", () => {
    assert.equal(isCamachoScmLabManagedPath(String.raw`C:\ProgramData\CamachoPOS\service\service-provision.json`), false);
    assert.equal(isCamachoScmLabManagedPath(String.raw`C:\CamachoPosScmLab\.lab-state\x.json`), false);
    assert.equal(isCamachoScmLabManagedPath(String.raw`C:\CamachoPosScmLab\not-32-hex\x.json`), false);
    assert.equal(isCamachoScmLabManagedPath(String.raw`C:\CamachoPosScmLab\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`), false);
    assert.throws(() => assertCamachoScmLabManagedPath(String.raw`D:\other\file.json`), /SCM_LAB_PATH_REJECTED/);
  });

  it("authorizes certification branches and rejects others", () => {
    assert.equal(isAuthorizedScmLabBranch("main"), true);
    assert.equal(isAuthorizedScmLabBranch("feat/p0-windows-login-install-readiness"), true);
    assert.equal(isAuthorizedScmLabBranch("cursor/scm-lab-certification-local04-0dad"), true);
    assert.equal(isAuthorizedScmLabBranch("cursor/scm-lab-certification-foo.bar-0dad"), true);
    assert.equal(isAuthorizedScmLabBranch("feature/random"), false);
    assert.equal(isAuthorizedScmLabBranch("cursor/scm-lab-certification-local04"), false);
    assert.throws(() => assertAuthorizedScmLabBranch("dev"), /SCM_LAB_BRANCH_REJECTED/);
  });

  it("keeps the commercial gate constant for lab surfaces", () => {
    assert.equal(SCM_LAB_COMMERCIAL_GATE, "SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN");
  });
});
