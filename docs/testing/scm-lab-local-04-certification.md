# SCM Lab Certification — LOCAL-04

Laboratory-only path to remint live SERVICE/DESKTOP provisions and run the physical
Windows SCM transport test. **Does not** enable commercial SCM Install, NSIS, or
`commercial_ready`.

Commercial gate remains:

`SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN`

## Prerequisites (disposable Windows VM)

- Elevated administrator session on a Hyper-V / VMware / VirtualBox guest
- Clean checkout of an authorized branch (`main`, `feat/p0-windows-login-install-readiness`,
  or `cursor/scm-lab-certification-*-0dad`)
- Lab root `C:\CamachoPosScmLab\<32hex>` with existing WinSW Manual/Stopped service
  bound to that lab ImagePath, DPAPI enrollments, and `scm-lab-identity.json`
- Isolated runtime prepared via `windows-scm-isolated-runtime.ps1` (Verify PASS)
- Compiled `packages/local-channel/native/build/Release/camacho_windows_pipe.node`
  copied into the lab `service\` folder (hash-pinned by mint/remint)

## Consolidated command

From the repository root on the VM:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\tools\operators\windows-scm-lab-certify.ps1 `
  -LabRoot 'C:\CamachoPosScmLab\<32hex>' `
  -IsolatedRuntime 'C:\CamachoPosScmLab\<32hex>\runtimes\<guid-32hex>' `
  -Phase All `
  -Apply
```

### Phases

| Phase | Purpose |
|---|---|
| `Status` | Lab gate readiness + asserts commercial preflight **rejects** lab paths |
| `Remint` | Rewrite expired `desktop-provision.json` / `service-provision.json` only; keeps DPAPI |
| `Enroll` | Full lab provision (ACL + DESKTOP/SERVICE enroll + mint) via `windows-scm-lab-provision.ps1` |
| `Physical` | Dependency ACL repair + Node/Electron `windows-scm-physical.test.ts` one-shot |
| `All` | Remint (if enrollments exist) + physical |

Fresh enrollments when private DPAPI files are missing:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\tools\operators\windows-scm-lab-certify.ps1 `
  -LabRoot 'C:\CamachoPosScmLab\<32hex>' `
  -IsolatedRuntime 'C:\CamachoPosScmLab\<32hex>\runtimes\<guid-32hex>' `
  -Phase Enroll `
  -Apply
```

Optional TTL (seconds, 300–28800, default 1800):

```powershell
$env:CAMACHO_SCM_LAB_HANDOFF_TTL_SECONDS = '3600'
```

## Evidence

- `$LabRoot\results\scm-lab-certify-report.json` — digests, window, `commercial_ready:false`
- `$LabRoot\results\service-physical.json` — SERVICE vitest JSON
- Console always prints `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN=ACTIVE`

## Isolation rules

- Lab preflight (`scm-lab-provision-preflight.mjs`) accepts **only** `CamachoPosScmLab` paths
- Commercial preflight (`scm-provision-preflight.mjs`) **rejects** those same paths
- `-Action Install`, NSIS `customInstall`, and `assertWindowsScmCommercialCertification`
  remain fail-closed until independent physical commercial evidence exists

## Operator closure (missing-script guard)

`windows-scm-isolated-runtime.ps1` dotsources `windows-scm-junction-acl.ps1` during
Prepare/Verify. The permanent closure test fails if any LOCAL-04 operator script
referenced under `tools/operators` is absent:

```bash
node --test tools/operators/windows-scm-operator-closure.test.mjs
```

On Windows CI the same suite ParseFile-loads every `.ps1` in the closure without
running Prepare/Verify or mutating ACLs.

## Isolated runtime controls vs `git archive`

Prepare exports HEAD with `git archive` and materializes `attempt/control/*` from
those archive bytes (not from a possibly CRLF working tree). Required controls:

- `windows-scm-isolated-runtime.mjs` / `.ps1`
- `windows-scm-junction-acl.ps1`
- `scm-lab-path-policy.mjs` (imported by the runtime when loaded from `control/`)

### Root cause (Windows Server 2022, HEAD 5cb5b3ea)

`git ls-tree` and `git archive` both contain `tools/operators/scm-lab-path-policy.mjs`
(no `export-ignore` / `export-subst`; attrs `text eol=lf`). Stage still failed with
`RUNTIME_CONTROL_NOT_IN_SNAPSHOT:tools/operators/scm-lab-path-policy.mjs` after bulk
`tar -xf` of the full archive — neighbouring controls under `tools/operators/` were
present. Fix: after bulk extract, rematerialize every required control from a
**per-path** `git archive <commit> <path>` member into `payload/` before install/smoke,
then copy those bytes into `attempt/control/`.

Evidence command (also on Windows CI):

```powershell
node tools/operators/windows-scm-isolated-runtime.mjs probe-archive $repo $attempt
```

Regression: `windows-scm-isolated-runtime.test.mjs` covers real archive membership,
CRLF clean-filter materialization, bulk-omit rematerialization, and probe-archive.

## Linux CI subset

```bash
pnpm run test:scm-lab-operators
# also included in:
pnpm run ci:supply-chain-tests
```
