# Selective QR-001 recovery matrix (#103 → main)

HEADs at start: POS main `e0c8c6fe`, Portal main `54210900`, tip #103 `6cb6bf42`.

| Funcionalidad | Canónica en main | Delta faltante | Origen | Decisión |
|---|---|---|---|---|
| CashPaymentDialog / cobro efectivo | SalePanel + CashPaymentDialog | — | main | CONSERVAR |
| Transferencia manual NEQUI/BREB | SalePanel report/confirm | — | main | CONSERVAR |
| QR-002 notice ingest | merchant-payment-notice-ingest + 041 | tip 025–027 / NoticePanel | main | RECHAZAR tip (subsumido) |
| Tip SalePanel wholesale | — | elimina CashPaymentDialog | #103 | RECHAZAR |
| Merchant destinations domain | contracts + sqlite MIGRATION_021 stubs | domain/commands/snapshot | #103 | PORTAR |
| Postgres destinations DDL | — | 024→**043** | #103 | PORTAR renumerado |
| Central device snapshot/floor/ack | DeviceProof path stubs | handlers + publisher | #103 | PORTAR vía main.ts HTTP |
| Local sync/projection | QR001 config env | sync/activation/verifier | #103 | PORTAR |
| MerchantPaymentMethods UI | — | display only | #103 | PORTAR sin NoticePanel |
| tip isolated-commercial-https | commercial-https-request-boundary | — | tip arquitectura antigua | RECHAZAR runtime tip |

Claim level for this PR after tests: MATERIALIZED + TESTED (unit). Not PRODUCTION_READY until CI exact-head and authorized merge.
