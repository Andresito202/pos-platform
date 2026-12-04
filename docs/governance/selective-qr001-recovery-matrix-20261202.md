# Selective QR-001 recovery matrix (#103 → main)

HEADs at start: POS main `e0c8c6fe`, Portal main `54210900`, tip #103 `6cb6bf42`.

| Funcionalidad | Canónica en main | Delta faltante | Origen | Decisión |
|---|---|---|---|---|
| CashPaymentDialog / cobro efectivo | SalePanel + CashPaymentDialog | — | main | CONSERVAR |
| Transferencia manual NEQUI/BREB | SalePanel report/confirm | — | main | CONSERVAR |
| QR-002 notice ingest | merchant-payment-notice-ingest + 041 | tip 025–027 / NoticePanel | main | RECHAZAR tip (subsumido) |
| Tip SalePanel wholesale | — | elimina CashPaymentDialog | #103 | RECHAZAR |
| Destinos del comercio | contratos y base SQLite MIGRATION_021 | esquemas de destino y snapshot en `packages/contracts`, comandos de publicación en Central, proyección verificada en POS Local | #103 | PORTAR por responsable, según DEC-017 |
| Postgres destinations DDL | — | 024→**043** | #103 | PORTAR renumerado |
| Central device snapshot/floor/ack | DeviceProof path stubs | handlers + publisher | #103 | PORTAR vía main.ts HTTP |
| Local sync/projection | QR001 config env | sync/activation/verifier | #103 | PORTAR |
| MerchantPaymentMethods UI | — | display only | #103 | PORTAR sin NoticePanel |
| tip isolated-commercial-https | commercial-https-request-boundary | — | tip arquitectura antigua | RECHAZAR runtime tip |

Claim level for this PR after tests: MATERIALIZED + TESTED (unit). Not PRODUCTION_READY until CI exact-head and authorized merge.

## Alcance de la integración

El [canal local](../../packages/local-channel/src/response-schemas.ts) valida la respuesta a `payment.destination.get`. El [manejador de Caja](../../apps/pos-local-service/src/commercial/commercial-request-handler.ts) comprueba sesión, permiso de lectura, empresa y vigencia de la proyección. Central publica el snapshot por el [canal del dispositivo](../../apps/central-authority/src/merchant-destination-device-http.ts). El Portal conserva su [flujo de aprovisionamiento](https://github.com/Andresito202/camacho-pos-comercial/blob/54210900340bf7dbbd433efbe84e966da1ba21bd/apps/commercial-api/src/modules/provisioning/provisioning.service.ts). La lectura del QR no cambia el estado del pedido ni confirma el pago. Los [checks de la PR](https://github.com/Andresito202/pos-platform/pull/168/checks) corresponden a la revisión seleccionada en GitHub.

## Revisión de la entrada Android (2026-12-04)

El [job de revisión](https://github.com/Andresito202/pos-platform/actions/runs/47335305876/job/145049031082) verificó la firma de Termux Releases con el keyring fijado en el repositorio y el SHA-256 del índice aarch64 (`c70aa40904b13541876d94c24b65a97df252da3398afd2b51693cc6d3619cc64`). De las ocho entradas cambió únicamente `nodejs-lts`, de 24.22.3 a 24.23.0. El paquete aarch64 figura en el índice con SHA-256 `28e23c835d723a70b75cfd3d530b4e4231c0e53c6d2ffa6426f77d0d9cb19b64`. La preparación, la verificación de los paquetes descargados y la compilación del APK siguen siendo pasos obligatorios del workflow.

## Certificación de la administración QR

- Central monta las operaciones de destinos sobre la sesión BUSINESS existente únicamente en preproducción y con QR-001 habilitado. Se conserva la protección de origen, sesión, MFA, CSRF y límites de la API original. Las escrituras revalidan la autorización dentro de su propia transacción.
- La identidad del dispositivo enrolado se abre exclusivamente al iniciar el componente QR. El despachador general de ventas conserva el proveedor y comportamiento de main.
- La prueba HTTPS de administración sustituye PostgreSQL y MFA en sus límites; no constituye certificación del recorrido completo. Antes de promover, verifica en preproducción el flujo administrador → publicación → snapshot firmado → proyección vigente → Caja. Ver un QR no confirma una transferencia.

### Prueba D-3 sin dinero ni servicios bancarios

La ruta canónica de migraciones incorpora `--merchant-destinations`. El job D-3 aplica 043, emite una sesión con MFA criptográfico de prueba, publica un PNG sintético por HTTPS con el administrador BUSINESS, autentica un dispositivo de prueba y verifica la firma y la proyección en SQLite. No usa una cuenta bancaria ni incluye credenciales en evidencia. La credencial de dispositivo se siembra en el PostgreSQL desechable; este circuito no acredita enrolamiento, custodia de Windows, pantalla física ni disposición de una preproducción comercial.
