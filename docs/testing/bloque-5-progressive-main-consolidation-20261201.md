# Bloque 5 — consolidación progresiva hacia main (2026-12-01)

**Sin merge a main hasta autorización final.**

## HEADs (contra `main@dc00e43a`, behind=0)

| PR | Tip | Archivos vs main | mergeable | Rol |
|---|---|---|---|---|
| Portal #9 | `b94d3df2` | 4 | clean | subsumido por #10 |
| Portal #10 | `49528a47` | 10 | clean | **candidato Portal** |
| POS #165 | tip post-align (ver PR) | CashDialog + CI compartido | clean | **primer POS** |
| POS #164 | `b1342762` | bridge/enroll/Android + CI | clean | **segundo POS** |
| POS #166 | `73376ea2` | #164+#165 + evidencias B5 | unstable→CI | atajo único opcional |
| POS #163 | `067e6d77` | 57 (lab) | clean | **certificación SCM only** |

## Archivos compartidos (#163/#164/#165)

| Archivo | #164=#165=#166 | #163 | Decisión estable |
|---|---|---|---|
| `.npmrc` | idéntico | idéntico | **GO** (store-dir, copy, @types hoist) |
| `pnpm-lock.yaml` | idéntico | idéntico | **GO** |
| `runtime-input-lock.json` | idéntico | idéntico | **GO** |
| `package.json` | idéntico | +scripts lab SCM | **productivo = #164/#165**; lab scripts quedan en #163 |
| `.gitignore` | idéntico (+`.pnpm-store`) | +patrones CamachoPosScmLab | **productivo = #164/#165**; patrones lab en #163 |

Simulación local: merge `#165`→`#164` y `#164`→`#165` **ambos CLEAN** tras alinear el informe de continuidad.

## Orden recomendado de merge (autorización pendiente)

1. **Portal #10** (`49528a47`) — incluye commits de #9; cerrar #9 como subsumido tras merge.
2. **POS #165** — CashPaymentDialog + SalePanel + CSS + unit/e2e + install CI.
3. **POS #164** — bridge/rotación, enrollment productivo, Android SSA/SAS, tests.
4. **POS #163** — **no merge** a main como paquete; mantener lab. Tras 2–3, rebase lab-only.
5. **Alternativa POS:** un solo merge de **#166** en lugar de 2+3 (mismo código productivo + evidencias B5).

## Portal — secretos / Prisma / deploy

- Migración `20261201224500_commercial_central_binding`: columnas UUID binding + `wirePreparedAt` (no destructiva).
- `COMMERCIAL_BRIDGE_KEY` ≥32 cuando origen Central está set; prod exige key.
- `COMMERCIAL_PROVISIONING_WORKER_ENABLED` default **false**; scheduler **nunca** en `isProduction`.
- HTTPS/SSRF guard + strip wire-body local-only.
- CI commercial-api **SUCCESS**. Auto-deploy: no activa worker ni Factus prod (`FACTUS_PAY_PRODUCTION_ENABLED` default false).

## #163 — extracción productiva

Ya cubierto por #164/#165: install argon2/store/lockfile. **No** trasladar a main: scripts LOCAL-04, `test:scm-lab-operators`, evidencias lab, ACL/junction tooling. Conservar `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN`.

## Seguridad post-merge

| Riesgo | Dictamen |
|---|---|
| SCM comercial auto-enable | **NO** — gates NSIS/refuse + flag vigente |
| Worker provisioning prod | **NO** — opt-in + blocked in production |
| FULFILLED prematuro | **NO** — receipts no vacíos |
| Enrollment/Android en desktop Windows SCM | **NO** — canales distintos; lab separado |

## Argon2

Config canónica en tip #164/#165. Runtime Linux hash/verify evidencia: `docs/testing/argon2-runtime-evidence-b5.json` (`allVerifyOk`, `allRejectWrong`).

## Dictámenes individuales (merge-ready)

| Componente | Dictamen | Condición |
|---|---|---|
| Portal #10 | **GO merge** (con auth) | CI SUCCESS; set secrets staging antes de usar bridge |
| Portal #9 | **GO subsumido** | no merge separado si #10 entra primero |
| POS #165 | **GO merge** (con auth) | CI exact-head tras push de alineación |
| POS #164 | **GO merge** (con auth) | tras #165 o vía #166; CI tip `b1342762` SUCCESS |
| POS #166 | **GO opcional** | CI exact-head completo; GitGuardian flaky vs secret-scan PASS |
| POS #163 | **NO-GO main** | lab LOCAL-04 only |

