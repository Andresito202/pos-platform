# Piloto de facturación electrónica por NIT

Este corte solo funciona en Central registrado como **PREPRODUCTION** con
`CENTRAL_FISCAL_PACKAGE_PILOT_ENABLED=1`, un SKU explícito
(`CENTRAL_FISCAL_PACKAGE_PILOT_SKU`) y su cantidad de documentos
(`CENTRAL_FISCAL_PACKAGE_PILOT_DOCUMENTS`). Aplicar 039/040 antes de habilitar
la migración 044 con `postgres:commercial:apply --fiscal-package-pilot`.
La oferta debe estar publicada en Central y coincidir con precio COP, cupo y
vigencia verificados. No publicar tarifas o vigencias estimadas.

1. Comercial envía un único pedido fiscal pagado mediante el puente autenticado.
   Central valida el NIT activo y registra **Pendiente de FACTUS** sin otorgar cupo.
2. El dueño de plataforma (sesión GLOBAL y MFA vigente) busca el pedido, coteja
   NIT y evidencia en el panel de aliados y registra referencia y vigencias.
   Solo entonces Central crea el paquete documentario.
3. El mismo rol puede suspenderlo. Se bloquean reservas nuevas, sin perder el
   historial ni el derecho a conciliar reservas anteriores. Activaciones y
   suspensiones quedan asociadas al actor; no hay reactivación en este piloto.

No se compra, asigna ni renueva saldo en FACTUS mediante la API. No se automatiza
el alta del NIT. Este corte no habilita emisión en el POS, no asigna cupo por
caja, no cubre bolsas compartidas y no cambia el flujo de cobro actual.
La certificación integral requiere pedido pagado por FACTUS Pay sandbox,
comercio de prueba, oferta aprobada y evidencia real del panel de aliados.
