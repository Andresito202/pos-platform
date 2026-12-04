import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SCM_LAB_WINSW_PIN_FILES,
  SCM_LAB_WINSW_SIGNED_SHA256,
  SCM_LAB_WINSW_SIGNER_THUMBPRINT,
} from "./windows-scm-lab-winsw-pins.mjs";

const operatorsDir = resolve(fileURLToPath(new URL(".", import.meta.url)));

describe("SCM lab WinSW Authenticode pins", () => {
  it("keeps thumbprint and signed hash in canonical uppercase hex form", () => {
    assert.match(SCM_LAB_WINSW_SIGNER_THUMBPRINT, /^[A-F0-9]{40}$/);
    assert.match(SCM_LAB_WINSW_SIGNED_SHA256, /^[A-F0-9]{64}$/);
  });

  it("rejects the expired 2026-10-30 lab signer pin", () => {
    assert.notEqual(
      SCM_LAB_WINSW_SIGNER_THUMBPRINT,
      "D66CDBD8B1564BF4B8A8F0664A3DCD17C39D0911",
    );
    assert.notEqual(
      SCM_LAB_WINSW_SIGNED_SHA256,
      "D405E480FE1B14ED3895E06A4F7B4DB758CF270F09A2C1B607F415E747C5A7CD",
    );
  });

  for (const entry of SCM_LAB_WINSW_PIN_FILES) {
    it(`embeds consistent Valid/Authenticode requirements in ${entry.file}`, () => {
      const text = readFileSync(join(operatorsDir, entry.file), "utf8");
      if (entry.requiresValidStatus) {
        assert.match(text, /Status\s*-eq\s*'Valid'/);
      }
      if (entry.requiresThumbprint) {
        assert.ok(
          text.includes(SCM_LAB_WINSW_SIGNER_THUMBPRINT),
          `${entry.file} missing current lab signer thumbprint`,
        );
        assert.ok(
          !text.includes("D66CDBD8B1564BF4B8A8F0664A3DCD17C39D0911"),
          `${entry.file} still pins expired lab signer`,
        );
      }
      if (entry.requiresHash) {
        assert.ok(
          text.includes(SCM_LAB_WINSW_SIGNED_SHA256),
          `${entry.file} missing current signed WinSW SHA-256`,
        );
        assert.ok(
          !text.includes("D405E480FE1B14ED3895E06A4F7B4DB758CF270F09A2C1B607F415E747C5A7CD"),
          `${entry.file} still pins expired signed WinSW hash`,
        );
      }
    });
  }
});
