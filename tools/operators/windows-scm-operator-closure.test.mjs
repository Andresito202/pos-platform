import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertOperatorClosureComplete,
  extractOperatorReferences,
  resolveOperatorClosure,
  SCM_LAB_OPERATOR_ENTRYPOINTS,
} from "./windows-scm-operator-closure.mjs";

const operatorsDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const windows = { skip: process.platform !== "win32" };

describe("SCM lab operator dependency closure", () => {
  it("detects referenced operator scripts that are absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "camacho-scm-operator-closure-"));
    try {
      writeFileSync(
        join(dir, "windows-scm-entry.ps1"),
        ". (Join-Path $PSScriptRoot 'windows-scm-junction-acl.ps1')\n",
        "utf8",
      );
      const result = resolveOperatorClosure(dir, ["windows-scm-entry.ps1"]);
      assert.deepEqual(result.missing, ["windows-scm-junction-acl.ps1"]);
      assert.throws(
        () => assertOperatorClosureComplete(dir, ["windows-scm-entry.ps1"]),
        /SCM_OPERATOR_SCRIPT_MISSING:windows-scm-junction-acl\.ps1/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the LOCAL-04 operator closure complete on disk", () => {
    const result = assertOperatorClosureComplete(operatorsDir);
    assert.ok(result.closure.includes("windows-scm-junction-acl.ps1"));
    assert.ok(result.closure.includes("windows-login-deployment-preflight.ps1"));
    assert.ok(result.closure.includes("windows-scm-isolated-runtime.ps1"));
    assert.deepEqual(result.missing, []);
    const isolated = readFileSync(join(operatorsDir, "windows-scm-isolated-runtime.ps1"), "utf8");
    assert.match(isolated, /windows-scm-junction-acl\.ps1/);
    assert.ok(
      extractOperatorReferences(isolated).includes("windows-scm-junction-acl.ps1"),
    );
  });

  it("requires every LOCAL-04 entrypoint seed to remain listed", () => {
    for (const name of SCM_LAB_OPERATOR_ENTRYPOINTS) {
      assert.ok(
        resolve(operatorsDir, name) === join(operatorsDir, name),
        name,
      );
      assert.equal(
        resolveOperatorClosure(operatorsDir, [name]).missing.includes(name),
        false,
        `entrypoint missing: ${name}`,
      );
    }
  });
});

describe("Windows SCM operator real load (parse, no mutation)", windows, () => {
  it("ParseFile-loads every PowerShell script in the LOCAL-04 closure", () => {
    const result = assertOperatorClosureComplete(operatorsDir);
    const scripts = result.closure.filter((name) => name.endsWith(".ps1"));
    assert.ok(scripts.includes("windows-scm-junction-acl.ps1"));
    assert.ok(scripts.includes("windows-scm-isolated-runtime.ps1"));
    assert.ok(scripts.includes("windows-scm-lab-certify.ps1"));

    const listPath = join(mkdtempSync(join(tmpdir(), "camacho-scm-ps-load-")), "scripts.txt");
    writeFileSync(listPath, scripts.map((name) => join(operatorsDir, name)).join("\n"), "utf8");
    const code = [
      "$ErrorActionPreference='Stop'",
      "$failed=@()",
      "Get-Content -LiteralPath $env:CAMACHO_SCM_OPERATOR_LIST | ForEach-Object {",
      "  $path=$_",
      "  if(-not (Test-Path -LiteralPath $path -PathType Leaf)){ $failed += ($path+':MISSING'); return }",
      "  $tokens=$null; $errors=$null",
      "  [void][System.Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)",
      "  if($errors.Count -ne 0){ $failed += ($path+':PARSE') }",
      "}",
      "if($failed.Count -ne 0){ ($failed -join [Environment]::NewLine) | Write-Error; exit 1 }",
      "Write-Output ('LOADED='+$env:CAMACHO_SCM_OPERATOR_COUNT)",
    ].join("\n");
    const encoded = Buffer.from(code, "utf16le").toString("base64");
    const proc = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          CAMACHO_SCM_OPERATOR_LIST: listPath,
          CAMACHO_SCM_OPERATOR_COUNT: String(scripts.length),
        },
        timeout: 60_000,
      },
    );
    assert.equal(proc.status, 0, proc.stderr || proc.stdout);
    assert.match(proc.stdout, new RegExp(`LOADED=${scripts.length}`));
    rmSync(join(listPath, ".."), { recursive: true, force: true });
  });

  it("dot-sources windows-scm-junction-acl.ps1 without executing Prepare/Verify", () => {
    const helper = join(operatorsDir, "windows-scm-junction-acl.ps1").replaceAll("'", "''");
    const runtime = join(operatorsDir, "windows-scm-isolated-runtime.ps1").replaceAll("'", "''");
    const code = `
$ErrorActionPreference='Stop'
. '${helper}'
if(-not (Get-Command Initialize-JunctionNative -ErrorAction SilentlyContinue)){throw 'JUNCTION_HELPER_NOT_LOADED'}
if(-not (Get-Command JunctionPlan -ErrorAction SilentlyContinue)){throw 'JUNCTION_PLAN_NOT_LOADED'}
if(-not (Get-Command JunctionSeal -ErrorAction SilentlyContinue)){throw 'JUNCTION_SEAL_NOT_LOADED'}
$tokens=$null; $errors=$null
[void][System.Management.Automation.Language.Parser]::ParseFile('${runtime}',[ref]$tokens,[ref]$errors)
if($errors.Count -ne 0){throw 'ISOLATED_RUNTIME_PARSE_FAILED'}
Write-Output 'JUNCTION_HELPER_LOAD=PASS'
`;
    const proc = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(code, "utf16le").toString("base64")],
      { encoding: "utf8", windowsHide: true, timeout: 30_000 },
    );
    assert.equal(proc.status, 0, proc.stderr || proc.stdout);
    assert.match(proc.stdout, /JUNCTION_HELPER_LOAD=PASS/);
  });
});
