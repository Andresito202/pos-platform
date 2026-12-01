

### Exact-head observation after neverBuiltDependencies

- Install step **PASS** on Windows: log line `dependencies have build scripts that were ignored: argon2`.
- G1.2 **SUCCESS** on `#163` `@d4f7eaf7` (install + typecheck + runtime).
- G1.2/SCM typecheck **flaky TS6231** on `#164` when store is `D:/.pnpm-store` (detached junction); same root cause documented in Bloque 2.
- Commercial ops **SUCCESS** on `#163`/`#165` with audit overrides untouched.
- Follow-up common fix: restore workspace `.npmrc` `store-dir=.pnpm-store` **without** `package-import-method=copy`.

### TS6231 follow-up (store-dir insufficient)

Exact-head `#165@636bd668`: install PASS (argon2 ignored; store under workspace `.pnpm-store`), but typecheck still failed with TS6231 resolving `@types/node` to `.pnpm-store/v3/files/<hash>`. Adding `package-import-method=copy` + `public-hoist-pattern[]=@types/*` now that argon2 is never-built.

### LOCAL-04 viability (Bloque 3)

**Verdict:** `-Phase All -Apply` certify is **not** executable on Cursor Cloud Linux or as certification on fresh GitHub `windows-2022` without a pre-seeded disposable Windows lab (`C:\CamachoPosScmLab\<32hex>`, Manual WinSW, DPAPI enrollments). Commercial gate stays `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN`.

**Zero-infra evidence on this branch tip:** `pnpm run test:scm-lab-operators` → **42 pass / 0 fail / 37 skipped** (operator closure, path policy, handoff window, binding, ACL, isolated-runtime unit coverage). PR workflow `windows-scm-lab-operator-closure` remains the hosted feasibility subset.

**Owner path when VM available:** Hyper-V `CamachoPOS-SCM-Lab` + `tools/operators/windows-scm-lab-certify.ps1 -Phase All -Apply` per `docs/testing/scm-lab-local-04-certification.md`. No hired infra; no commercial enablement.

