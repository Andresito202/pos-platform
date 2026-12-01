# Bloque 5 — consolidación y certificación cloud (2026-12-01)

## Exact HEADs verificados (ChatGPT + re-fetch)

| Surface | Tip | CI |
|---|---|---|
| POS #163 | `067e6d77` | 12/12 SUCCESS (lab LOCAL-04) |
| POS #164 | `b1342762` | 11/11 SUCCESS |
| POS #165 | `ba648e6b` | 11/11 SUCCESS |
| Portal #9 | `b94d3df2` | ancestor of #10 |
| Portal #10 | `49528a47` | Commercial API invariants SUCCESS |

Total citado: **35/35** workflows aprobados. PRs permanecen abiertos. Sin merge a `main`.

## Matriz de compatibilidad

| Tema | #163 | #164 | #165 | Portal #10 |
|---|---|---|---|---|
| CI argon2 / store / @types | compartido (cherry-pick) | sí | sí | n/a |
| SCM lab LOCAL-04 scripts | **lab only** | docs only | no | no |
| Enrollment + Android SSA/SAS | no | **productivo** | no | n/a |
| CashPaymentDialog | no | no | **productivo** | n/a |
| Bridge key + FULFILLED + bind + HTTPS | n/a | smoke/docs | n/a | **productivo** |
| Lockfile / `.npmrc` overlap | sí | sí | sí | n/a |

Dependencias: #165 y #164 comparten base `main@dc00e43a` + fixes CI; #10 incluye #9. #163 no debe mezclarse en el candidato productivo.

## Candidato integrado

- Rama: `cursor/commercial-cloud-candidate-46dc`
- Base: `#164@b1342762` + merge `#165` (CashPaymentDialog + e2e confirm)
- **Excluido:** scripts/evidencias SCM lab de #163
- Portal comercial sigue en `#10@49528a47` (no rebase forzado aquí)

## Argon2 runtime (cloud Linux x64)

Config: `neverBuiltDependencies:["argon2"]`, `package-import-method=copy`, `store-dir=.pnpm-store`, `@types/*` hoist.

Evidencia real (no solo install/tsc): hash+verify Argon2id 20 muestras — `allVerifyOk=true`, `allRejectWrong=true`.

| | p50 | p95 | p99 |
|---|---|---|---|
| hash_ms | 17.8 | 42.9 | 42.9 |
| verify_ms | 35.0 | 160.8 | 160.8 |

Archivo: `/opt/cursor/artifacts/argon2-runtime-evidence-b5.json` (también versionado bajo docs/testing si se copia).

Windows: CI G1.2/NSIS/SCM candidate **SUCCESS** en tips verificados con install `argon2` ignored (prebuild). Runtime hash en Windows runner no se re-ejecutó en este turn; se acredita vía G1.2 session bootstrap PASS.

## E2E comercial (alcance observado)

### Unit / aislamiento (reutilizado, no reconstruido)

| Caso | Evidencia |
|---|---|
| Binding requerido / no send | Portal `provisioning.service.test.ts` |
| Bridge key corta / 403 | Portal tests + Central bridge smoke |
| Empty receipts → no FULFILLED | Portal activation-status tests |
| DeviceProof binding reject | `android-business-native-central.test.ts` |
| exchangeToken → SSA/SAS | same (tip #164) |
| Capacity duplicate/excess/expired/revoked | `license-capacity.test.ts` |
| SSA sequence replay | `session-assertion-*.test.ts` |
| ISSUED → accept → receipts (PG+HTTPS) | postgres-033 + `license-local-acceptance-postgres-probe` (TARGET SUCCESS on #164) |

### Integral cross-repo en este entorno

Sin Docker/Postgres local en la VM candidata: el circuito PG+HTTPS se acredita por **TARGET** ya verde en `#164` (postgres-033) + Portal CI verde. Staging efímero dedicado no contratado; candidato re-ejecuta TARGET al push.

FULFILLED prematuro: Portal exige receipts no vacíos — cubierto por tests unitarios (no solo docs).

## Artefactos

| Artefacto | Origen | SHA-256 |
|---|---|---|
| APK unsigned | CI Android commercial build `#164@b1342762` run 46766610031 | `e31b8254b50a6156b08a94cc9ebb0ae7ed0644f5e60af1c18485b73526d67dc9` |
| Archivo local | `/opt/cursor/artifacts/camacho-pos-colombia-unsigned-b1342762.apk` | mismo |
| Windows NSIS | CI NSIS refuse-uncertified SUCCESS (no habilita SCM comercial) | ver run 46766610150 |
| Portal | tip `49528a47` | CI invariants SUCCESS |

No declaración de certificación física / Store / SCM comercial.

## Rendimiento (microbenchmark honest scope)

Escenario completo 10 empresas / 30 cajas / 3000 ventas **no** ejecutado end-to-end aquí (sin staging Postgres+Central+Portal concurrente en esta VM).

Lo medido: Argon2id hash/verify p50/p95/p99 arriba. Throughput password-ops ≈ 20 hash+verify secuenciales en ~1–2 s en Linux cloud.

**NO-GO** para extrapolar capacidad comercial a producción sin corrida de carga dedicada.

## LOCAL-04

Pendiente **owner Windows VM only**. Conservar `SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN`. No bloquea el candidato cloud.

## Orden de merge recomendado (cuando el propietario autorice)

1. Portal #9 → luego #10 (o sólo #10 si squash incluye #9)
2. POS #164 (CI + enrollment + Android)
3. POS #165 (CashPaymentDialog) — o candidato integrado en su lugar
4. POS #163 **aparte** (lab) — no mezclar con productivo

Alternativa: merge del candidato `commercial-cloud-candidate` tras CI exact-head verde, manteniendo #163 lab separado.

## Dictamen GO / NO-GO por componente

| Componente | Dictamen | Nota |
|---|---|---|
| CI install Windows (argon2 never-built + store/copy) | **GO** cloud | Tips verificados SUCCESS |
| Argon2 hash/verify runtime Linux | **GO** | Evidencia JSON |
| CashPaymentDialog | **GO** cloud CI | #165 11/11; en candidato |
| Enrollment productivo Android | **GO** unit + tip CI | Falta staging DeviceProof físico |
| SSA/SAS token_exchange | **GO** unit + mount | Falta E2E staging HTTPS |
| Portal FULFILLED + bind + HTTPS guard | **GO** Portal CI | |
| Receipts postgres-033 | **GO** via TARGET #164 | Re-run on candidate |
| APK candidato | **GO** artifact unsigned | No firma comercial/Store |
| Windows instalador comercial SCM | **NO-GO** | Refuse-uncertified; flag intacto |
| Staging cloud completo | **NO-GO** aún | Sin entorno efímero con secretos reales aquí |
| Carga 3000 ventas/día | **NO-GO** | Sin evidencia integral |
| LOCAL-04 Apply | **NO-GO** cloud | Owner VM |
| Merge a main | **NO-GO** | Orden arriba pendiente autorización |
