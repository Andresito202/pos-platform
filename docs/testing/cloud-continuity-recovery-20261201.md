# Continuidad cloud — recuperación, diagnóstico y bloqueos (2026-12-01)

| Campo | Valor |
|---|---|
| Fecha UTC | 2026-12-01 |
| Agente | `bc-7e2f8685-3526-4e66-b983-ff37c6c146dc` |
| pos-platform `main` HEAD verificado | `dc00e43ad2ddc9a9e90b2823e972c70b0afde4a5` |
| camacho-pos-comercial `main` HEAD verificado | `99157cf1f5317f62a5b15ffcdedb8fc1bd3e397f` |
| Acceso GitHub pos-platform | admin / push / pull — verificado |
| Acceso GitHub camacho-pos-comercial | admin / push / pull — verificado |
| Entorno este agente | Cursor Cloud Linux; Docker **ausente**; sin host Windows; sin Hyper-V |
| Merge a `main` | **NO** |
| Producción / DNS / VPS | **NO** |

Este informe no sustituye `docs/governance/tablero-materializacion.md` ni acredita peldaños superiores a la evidencia citada. Donde `docs/product/backlog.md` dice `ABSENT` para Electron/Local Service/Nest y el árbol de `main` ya contiene `apps/*`, **manda el código**.

## A. HEAD reales

### pos-platform

- `main`: `dc00e43a` — merge PR #161 (`Bind paid commercial orders to POS license activation`).
- CI post-merge exact-head observado: TARGET foundation, Main push governance, Central Sync gate, Windows local runtime, CodeQL, secret-scan — `success` (run `46143306602` y vecinos); FACTUS sandbox exceptional — `skipped`.
- Ramas remotas: 85+. Línea de laboratorio SCM abierta: `cursor/scm-lab-certification-local04-0dad` (PR #163).
- PRs abiertos relevantes: #163 (SCM LOCAL-04), #162 (quality draft), #136 (Android), #127 (SCM Central draft), más PRs históricos draft hacia bases no-`main`.

### camacho-pos-comercial

- `main`: `99157cf1` — merge PR #7 (`Keep commercial orders pending after Central delivery`).
- CI `commercial-api` en ese HEAD: `success` (run `46102736745`).
- PRs abiertos: #1 foundation, #3/#4/#5/#6 drafts, #8 quality draft, #2 superseded.

## B. Salud operativa (síntesis)

| Área | Implementación en `main` | Integración | Pruebas | Certificación comercial | Viabilidad cloud |
|---|---|---|---|---|---|
| Monorepo / Nx / contratos | IMPLEMENTADO | YES | CI main PASS | N/A | YES |
| Central Authority (Nest) | IMPLEMENTADO (`apps/central-authority`) | PARTIAL (sin staging HTTPS vivo aquí) | unit/CI | NO | PARTIAL (falta PG+secrets) |
| PostgreSQL + migrations | IMPLEMENTADO (001/002/003+comerciales) | CI PASS; prod/staging NO | CI PASS | NO deploy | PARTIAL (Docker ausente en este VM) |
| POS Electron | IMPLEMENTADO | PARTIAL (IPC/servicio) | CI/unit | NO | PARTIAL (GUI/Windows) |
| POS Local Service / SCM | IMPLEMENTADO + gate comercial activo | PARTIAL lab | CI unit PASS; Windows lab pendiente | BLOQUEADO `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN` | PARTIAL (GA Windows feasibility ≠ certificación) |
| Android | IMPLEMENTADO (`apps/pos-android`); APK unsigned en Actions | PARTIAL (PR #136 abierta) | build CI | NO login certificado | PARTIAL |
| Portal comercial | IMPLEMENTADO en repo hermano `main` mínimo + PRs | PARTIAL (bridge/provision) | API CI PASS | NO | YES para API/unit |
| Licencias / capacidad / DeviceProof | IMPLEMENTADO en código Central/local | PARTIAL | unit | NO E2E comercial | PARTIAL |
| Outbox/Inbox / ventas offline | IMPLEMENTADO | PARTIAL sync | Central Sync gate CI PASS | NO E2E multi-caja | PARTIAL |
| FACTUS / e-invoicing | Adapter + rutas; sandbox gated | PARTIAL | unit; sandbox CI skipped sin secrets | NO productivo | C (credenciales) |
| Nequi/Bre-B | Código/QR phase PRs | PARTIAL / draft | parcial | NO | PARTIAL |
| Observabilidad / PITR docs | Código/docs | PARTIAL | parcial | NO | PARTIAL |
| Instaladores NSIS / APK | Scripts + gates | PARTIAL | NSIS gates CI; APK artifact | NO firma comercial | PARTIAL |
| CI/CD | 30 workflows pos-platform; 5 comercial | YES | main verde; PR #163 inestable hasta fix | N/A | YES |

## C. Trabajo anterior recuperado

### Cursor Cloud Agents (este entorno)

| Agente | Estado | Rama | Recuperación |
|---|---|---|---|
| [Integración SCM diagnóstico](bc-315b5a8d-d705-4d0d-b3c3-489d8d9dc53a) | ERROR | varias (`#127`/`#130`/`#136`/`#137`/`#138`) | transcript recuperado; prep OTel/k6/Docker **truncada sin commit** |
| [Repositorio del pos](bc-fdc0772e-1391-4cad-b75e-ec54f0161766) | ERROR | `cursor/wave7-factus-1766` / #114 | olas 0–3 merged; #112/#114 pendientes; gate FACTUS exceptional interrumpido |
| [Cobro efectivo rediseño](bc-6baa27a8-2533-4d42-9453-066655a80cf5) | IDLE | `cursor/commercial-design-review-0d11` | `CashPaymentDialog` **sin commit/push**; requiere worker Windows |
| [Permisos de repositorio](bc-a6f4296b-46cb-414e-8e17-9760330b0d11) | IDLE | `cursor/commercial-design-review-0d11` / #106 | launcher design-review publicado; CashPaymentDialog Windows pendiente |
| SCM lab LOCAL-04 (`bc-924e4a21…`) | no accesible | PR #163 | **NO VERIFICADO** (transcript no disponible) |

Hallazgos clave de transcripts (no inventados):

- Trabajo de cobro efectivo / HMR quedó **solo en working tree de sesión** (no GitHub) → clasificar **EXCLUSIVAMENTE LOCAL / sesión cloud no publicada**.
- `camacho-pos-comercial` `main` carecía del header bridge hacia Central (contrato pos-platform) → corregido en PR comercial bridge-key (esta continuidad).
- Drift documental: `backlog.md` / `materialization-state.md` aún dicen apps ABSENT frente a 4 apps en `main`.

### GitHub

- PR #163 y workflows/artefactos asociados: **DISPONIBLE EN GITHUB**.
- APK `camacho-pos-android-unsigned` (p. ej. run `46538374341`): **DISPONIBLE EN GITHUB**.
- Evidencia documental SCM G1/G2 JSON: `docs/testing/evidence/windows-scm-g1-g2-2026-10-29.json`.
- Scripts versionados: `install-camacho-local-service.ps1`, `scm-provision-preflight.mjs`.

## D. Información exclusivamente local / no verificada

| Recurso | Clasificación |
|---|---|
| `install-camacho-local-service.ps1` | **DISPONIBLE EN GITHUB** (`apps/pos-desktop/packaging/…`) |
| `scm-provision-preflight.mjs` | **DISPONIBLE EN GITHUB** (`tools/operators/…`) |
| `pos-local-service-win32-x64-scm-candidate.tar.gz` | **EXCLUSIVAMENTE LOCAL** / **NO VERIFICADO** en GitHub ni Actions artifacts |
| `shutdown-vm-final.json` | **EXCLUSIVAMENTE LOCAL** / **NO VERIFICADO** |
| `jornada-cierre-elev.ps1` | **EXCLUSIVAMENTE LOCAL** / **NO VERIFICADO** |
| Evidencias SCM/DPAPI/Named Pipes/DeviceProof de `E:\CamachoPosLab\…` | **EXCLUSIVAMENTE LOCAL** (rutas de laboratorio no presentes aquí) |
| Working tree / dist Windows del PC | **EXCLUSIVAMENTE LOCAL** |
| Hyper-V `CamachoPOS-SCM-Lab` estado | **NO VERIFICADO** (máquina local apagada) |

No se declara recuperado ningún blob sin existencia verificada.

## E. Avance verificable (no porcentajes)

Separado por criterio:

1. **Desarrollo**: amplio en `main` (POS local, desktop, central-authority, android, portal hermano).
2. **Integración**: parcial; bridge/portal/ordenes pagadas recientes en main; SCM comercial y staging HTTPS no cerrados.
3. **Pruebas**: CI de `main` verde en HEAD citado; gates unitarios SCM comerciales siguen lanzando `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN` (esperado).
4. **Certificación comercial**: **NO**; LOCAL-01/02 reportados históricamente; LOCAL-03/04 condicionados; gate comercial intacto.

## F. Bloqueos resueltos en esta ejecución

| Ítem | Evidencia |
|---|---|
| CI PR #163 roto por pre-seal antes de `listen` | Fixes `3afbbc38` + `ac165429`: seal tras bind; fixtures tipadas. Tests locales stop/fail-closed **5/5 PASS**. |
| Typecheck PR #163 (`cache` incompleto) | `ac165429` completa `leaseId`/`capsule` al sobrescribir cache. |
| Bridge Central sin header en comercial `main` | PR [#9](https://github.com/Andresito202/camacho-pos-comercial/pull/9) `@734ef7b` — 4 unit tests PASS; CI `Commercial API invariants` **SUCCESS** (run `46755543635`). |
| Acceso R/W ambos repos + clone comercial | Verificado. |
| Continuidad documental fuera del PC | Este archivo + PR #164. |

## G. Cambios implementados

1. Fix CI SCM transport/typecheck en PR #163 (`3afbbc38`, `ac165429`).
2. Informe de continuidad cloud (PR #164).
3. Fix bridge key provisioning en `camacho-pos-comercial` (PR nuevo).
4. (Sin merge a `main`.)

## H. Commits y PRs

- SCM: https://github.com/Andresito202/pos-platform/commit/ac165429
- PR #163: https://github.com/Andresito202/pos-platform/pull/163
- Continuidad PR #164: https://github.com/Andresito202/pos-platform/pull/164
- Bridge comercial PR #9: https://github.com/Andresito202/camacho-pos-comercial/pull/9

## I. CI asociado al HEAD correcto

- `main@dc00e43a`: checks post-merge SUCCESS (salvo FACTUS sandbox skipped).
- PR #163 `@3afbbc38`: TARGET/typecheck **failure** por tipado de cache (corregido en `ac165429`); vulnerability audit también **failure** (`cross-spawn`/`ws`/`tar`) — tratar como deuda de supply-chain del HEAD de la PR, no como PASS.
- PR #163 `@ac165429`: CI re-disparado; no declarar PASS hasta observación exact-head.

## J. Pruebas en este entorno

| Suite | Resultado observado |
|---|---|
| `windows-scm-stop` + `windows-scm-transport-failclosed` | **5 passed** |
| SCM commercial gate / descriptor / host-identity | **24 passed**, 2 skipped |
| PostgreSQL migrations locales | **OMITIDO** — Docker ausente en este VM |
| Certificación Windows SCM / DPAPI / Named Pipes reales | **OMITIDO** — sin host Windows / Hyper-V |
| E2E portal→POS comercial | **OMITIDO** — sin staging HTTPS + secrets + DeviceProof |
| FACTUS sandbox real | **OMITIDO** — sin credenciales |

## K. Artefactos

- Documentales: este informe.
- GitHub Actions existentes: APK unsigned, SBOM, CodeQL, gates; **no** tarball SCM candidate ni `shutdown-vm-final.json`.

## L. Bloqueos externos restantes (clasificación)

| Bloqueo | Clase | Estado en HEAD actual |
|---|---|---|
| `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN` | D (+B parcial en GA Windows) | **VIGENTE** en código (`assertWindowsScmCommercialCertification`, NSIS, preflight) |
| LOCAL-04 certify Apply en VM | D | Pendiente máquina Windows disposable |
| Central PG + origen HTTPS + provisiones GLOBAL/BUSINESS | B/C | Pendiente infraestructura/secrets |
| DeviceProof / enrolamiento real | D/C | No E2E |
| Renovación access/refresh + SSA/SAS productivo | B/C | Código parcial; no staging |
| Medios de pago reales (Nequi/Bre-B/Factus Pay prod) | C | Mocks/sandbox no equivalen a integración |
| Login Android certificado | D/C | Pendiente |
| Integridad SALE_CREATED canónica en runtime productivo | B | Requiere caller-reachable real |

### A — resolubles ya en cloud

- Corregir CI de PRs (hecho en #163).
- Typecheck/unit/contracts/domain/local-service tests Linux.
- Documentar continuidad y matriz de bloqueos.
- Compilar/publicar APK unsigned vía Actions.
- Ejecutar workflows Windows **feasibility** (no certificación comercial).

### B — cloud con infra adicional

- Postgres efímero + Central + commercial-api staging HTTPS.
- Emuladores Android / runners Windows con privilegios reales.
- Gates Central Sync con persistencia observada fuera de CI stub.

### C — credenciales externas

- Factus sandbox/prod keys, bridge keys, WebAuthn GLOBAL, TLS comercial.

### D — hardware / PC local

- Hyper-V lab, DPAPI `NT SERVICE`, Named Pipes ACL reales, periféricos, evidencias `E:\…`.

## M. Actividades que requieren encender el computador

1. Reabrir Hyper-V `CamachoPOS-SCM-Lab` / `E:\CamachoPosLab\Windows\LOCAL-04\FINAL`.
2. Recuperar tarball candidato, `shutdown-vm-final.json`, `jornada-cierre-elev.ps1` si existen en disco.
3. Ejecutar `windows-scm-lab-certify.ps1 -Phase All -Apply` (procedimiento PR #163) sin habilitar comercial.
4. Inspeccionar working tree/dist Windows no publicados.
5. Periféricos reales (impresora, báscula, datáfono, teléfono).

## N. Próximo bloque 100% cloud

1. Confirmar CI exact-head verde de PR #163 tras `3afbbc38`.
2. Mantener `commercial_ready=false`; no retirar el gate.
3. En paralelo: levantar propuesta staging efímero (Central + PG + commercial-api) **sin** DNS productivo cuando existan secrets de laboratorio.
4. Seguir PRs Android #136 y portal #1/#5 sólo con contratos ya versionados.

## O. Dictámenes

| Dictamen | Veredicto | Sustento |
|---|---|---|
| GO CLOUD DEVELOPMENT | **GO** | Ambos repos con push; `main` CI verde; fix CI publicado; unit SCM gate reproducible en Linux. |
| GO STAGING | **NO-GO STAGING** | Sin Docker en este VM; sin origen HTTPS comercial; sin secrets GLOBAL/bridge/Factus de lab; sin PG Central provisionado aquí. |
| GO COMERCIAL | **NO-GO COMERCIAL** | Gate SCM vigente; DeviceProof/enrolamiento/Windows service identity no certificados; sin E2E portal→POS; sin pagos productivos. |

## Dependencias entre repositorios

- `camacho-pos-comercial` emite pedidos/provisioning hacia Central (`CENTRAL_AUTHORITY_ORIGIN`, bridge keys).
- `pos-platform` posee Central, licencias, capacidad, POS local/desktop/android.
- Entorno Cursor actual: un environment con `pos-platform`; `camacho-pos-comercial` se opera vía clone/agentes coordinados (no multi-repo único en el mismo environment.json).

## Controles respetados

- No se debilitó `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN`.
- No se sustituyó DPAPI.
- No se usó `continue-on-error` para ocultar certificación.
- No se fusionó a `main`.
- No se publicaron secretos ni evidencias DPAPI.


## Bloque 2 — 2026-12-01 (cloud continuation)

### P1 Dependency security audit

- Root cause on **main and open PRs**: transitive `cross-spawn@7.0.6` (GHSA high), `ws@8.21.3` (high), `tar@7.5.23` (high; floor override `>=7.5.23` kept the vulnerable line).
- Fix: pnpm overrides `cross-spawn@7.1.0`, `ws>=8.23.0`, `tar>=8.0.0` + lockfile refresh.
- Observed: `pnpm ci:vulnerability-audit` **PASS**; CI Commercial operations preparation **SUCCESS** on `#164` `@581d54b2` and `#163` `@fa59faf9`.

### P2/P3 Windows SCM + G1.2 typecheck

- Earlier TS6231 on `@types/node` via `D:/.pnpm-store` after vitest PASS.
- First remediation `package-import-method=copy` **broke** Windows `argon2`/`node-gyp-build` install.
- Current remediation: workspace `store-dir=.pnpm-store` (`.npmrc` + gitignore). HEADs: `#164` `9530c283`, `#163` `a60748f7`.

### P4 Portal ↔ Central bridge

- Header `x-central-commercial-bridge-key` matches `COMMERCIAL_BRIDGE_KEY_HEADER`.
- Portal PR #9 already SUCCESS on Commercial API invariants.
- Added Central dual-key rotation (`COMMERCIAL_BRIDGE_KEY_PREVIOUS`), wrong-key unit coverage, and isolated Portal→Central cloud smoke (`portal-central-bridge-cloud-smoke.test.ts`) **17/17** with portal provisioning tests **5/5**.

### P5 CashPaymentDialog

- Recoverable **source in transcripts** (uncommitted design-review); reconstructed as productive code on `cursor/cash-payment-dialog-46dc` (separate from SCM).
- Local: SalePanel + CashPaymentDialog **42/42 PASS**.


## Bloque 3 — 2026-12-01 CI estabilización

### HEAD citados por ChatGPT vs tip remoto

| PR | ChatGPT HEAD | Tip tras fix común |
|---|---|---|
| #163 | `e3f4d96e` | `d4f7eaf7` |
| #164 | `0830fdae` | `8728d8f9` |
| #165 | `84fbf4c6` | `79e12e02` |
| Portal #9 | `b94d3df2` | CI SUCCESS (sin cambio de install) |

### Causa raíz demostrada (compartida)

1. Override necesario `cross-spawn@7.1.0` hace fallar en Windows el script `argon2` → `cross-env … node-gyp-build` con `MODULE_NOT_FOUND` hacia `node-gyp-build@4.8.4/...` bajo la raíz del repo.
2. `.pnpmfile.cjs` **no** reescribió el lifecycle script en `node_modules` y además rompió `portable-image` (`ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` / `pnpmfileChecksum` porque el Dockerfile no copia el pnpmfile).
3. `main@dc00e43a` Windows G1.2 histórico **SUCCESS** sin ese override.

### Corrección común (una sola, cherry-pick a #163/#164/#165)

- Eliminar `.pnpmfile.cjs`.
- `pnpm.neverBuiltDependencies: ["argon2"]` (prebuilds incluyen `win32-x64`).
- Conservar overrides de auditoría (Commercial ops vulnerability gate intacto).

### Exact-head observation after neverBuiltDependencies

- Install step **PASS** on Windows: log line `dependencies have build scripts that were ignored: argon2`.
- G1.2 **SUCCESS** on `#163` `@d4f7eaf7` (install + typecheck + runtime).
- G1.2/SCM typecheck **flaky TS6231** on `#164` when store is `D:/.pnpm-store` (detached junction); same root cause documented in Bloque 2.
- Commercial ops **SUCCESS** on `#163`/`#165` with audit overrides untouched.
- Follow-up common fix: restore workspace `.npmrc` `store-dir=.pnpm-store` **without** `package-import-method=copy`.

### LOCAL-04 cloud viability (preliminary)

- GitHub `windows-2022` already runs G1.2, NSIS refuse-uncertified, SCM candidate persistence, hosted SCM feasibility — **not** full LOCAL-04 Apply certify.
- LOCAL-04 Apply needs isolated lab tree (`C:\CamachoPosScmLab\…` / historical Hyper-V paths), SERVICE vs Desktop identity handoff evidence, and still must keep `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN`.
- Feasible next step without hiring infra: use existing GitHub-hosted Windows jobs + optional Cursor/self-hosted disposable Windows **lab-only** `-Phase All -Apply` when a free runner/VM is owner-provided; do **not** enable commercial SCM or contract new cloud.

### TS6231 follow-up (store-dir insufficient)

Exact-head `#165@636bd668`: install PASS (argon2 ignored; store under workspace `.pnpm-store`), but typecheck still failed with TS6231 resolving `@types/node` to `.pnpm-store/v3/files/<hash>`. Adding `package-import-method=copy` + `public-hoist-pattern[]=@types/*` now that argon2 is never-built.

### Exact-head post-fix (observed 2026-12-01 cloud)

| PR | Tip | Install/G1.2/SCM/Commercial/Android | TARGET |
|---|---|---|---|
| #163 | `067e6d77` | SUCCESS (incl. Windows SCM lab operator closure) | TypeScript+SQLite+PG SUCCESS; Windows local runtime in progress / watch |
| #164 | `5040ebbb` | SUCCESS | TypeScript+SQLite+PG SUCCESS; Windows local runtime in progress / watch |
| #165 | `2f734f34` → `ba648e6b` | SUCCESS on `2f734f34` | Failed e2e `sale-completed` (dialog not confirmed). Tip `ba648e6b` completes confirm-cash path in real-channel e2e |
| Portal #10 | `3ae83c6` | — | InputJsonValue cast; commercial-api-invariants re-run |

Shared install root cause remains: `cross-spawn@7.1.0` + argon2 lifecycle → `neverBuiltDependencies: ["argon2"]` + workspace `store-dir=.pnpm-store` + `package-import-method=copy` + `@types/*` hoist. Vulnerability audit path untouched (Commercial ops SUCCESS on three tips).

### LOCAL-04 Apply (decision)

- **Owner Windows VM only** for `-Phase All -Apply` / certify; cloud runners remain refuse-uncertified + candidate persistence.
- Operators inventory documented separately on #163 (42/0/37). Do not enable commercial SCM without certification.

### Commercial circuit — next executable (post Portal bind/FULFILLED)

Audited existing Central + local-service surfaces (no rebuild of bridge / CashPaymentDialog):

1. Local acceptance → `activation-status` receipts already probed in `license-local-acceptance-postgres-probe.ts` (postgres-033).
2. Thin enrollment client landed: `apps/pos-local-service/src/security/device-enrollment-central.ts` (`submitDeviceEnrollmentToCentral`) — prepare → `POST /v1/device-enrollment` → complete; HTTPS origin fail-closed; **3/3** unit tests. Not yet mounted in productive `main` composition.
3. Next after enrollment: Android native token → SSA/SAS via existing `android-business-native-central.ts` / `commercial-session-artifacts.ts`.


## Bloque 4 — 2026-12-01 enrolamiento productivo + Android auth

### Exact-head typecheck regression `@6bdda79a`

- Root cause: `submitDeviceEnrollmentToCentral` return type omitted `ACTIVATION_SECRET_INVALID` from `EnrollmentDecision` → TS2322 on D-3 and Commercial ops affected typecheck.
- Upload D-3 evidence failure was **secondary** (`if-no-files-found: error` after typecheck aborted before artifacts).
- Fix: return `EnrollmentDecision` verbatim.

### Productive enrollment caller

- `enrollAndroidDeviceFromProvision` in `android-commercial-native-composition.ts` → `submitDeviceEnrollmentToCentral`.
- Android host boot: when provision has `device_enrollment`, enroll before `createAndroidCentralServices`.
- Host message `android.device.enroll` + Kotlin `LocalPosService.enrollDevice` for idempotent retry.
- Unit: enrollment central 3/3 + composition fail-closed + service 5/5 + Android native refresh/SSA 1/1.

### Android SSA/SAS (already productive)

- `android.business.token_exchange` → `exchangeToken` → `/v1/business-session/assertions` + `/authorization` → `AndroidBusinessSessionActivation.activate`.
- Refresh/revoke paths already wired on host.

### Receipts / FULFILLED

- Unchanged: postgres-033 `license-local-acceptance-postgres-probe` remains the PG+HTTPS evidence for ISSUED → accept → receipts; Portal #10 polls activation-status and refuses premature FULFILLED.
