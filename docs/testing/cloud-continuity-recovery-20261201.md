

### Exact-head observation after neverBuiltDependencies

- Install step **PASS** on Windows: log line `dependencies have build scripts that were ignored: argon2`.
- G1.2 **SUCCESS** on `#163` `@d4f7eaf7` (install + typecheck + runtime).
- G1.2/SCM typecheck **flaky TS6231** on `#164` when store is `D:/.pnpm-store` (detached junction); same root cause documented in Bloque 2.
- Commercial ops **SUCCESS** on `#163`/`#165` with audit overrides untouched.
- Follow-up common fix: restore workspace `.npmrc` `store-dir=.pnpm-store` **without** `package-import-method=copy`.

