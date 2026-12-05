# Ofertas privadas para un comercio

El catálogo general de licencias no es una bandeja de ofertas. Este cambio
añade una bandeja privada en Central con dos operaciones distintas:

* **Superadministrador:** en `/platform`, «Ofertas para un comercio». Consulta
  la organización y el comercio por sus referencias de Central. Verifica el
  nombre devuelto antes de publicar un beneficio de pronto pago u oferta
  especial. Debe indicar el título, porcentaje (5/10/15), condiciones claras y
  fecha límite en hora de Colombia (hasta 90 días). Puede retirar la oferta
  conservando el historial. Publicar de nuevo el mismo identificador solo es
  idempotente si coinciden los datos y el autor.
* **Administrador del comercio:** en `/business`, «Ofertas para tu comercio».
  Solo ve las vigentes de las empresas donde tiene el rol empresarial activo
  OWNER o GENERAL_ADMIN a nivel de comercio. No puede crear, editar ni
  ejecutar una oferta. No se muestra a un cajero, un supervisor, otra empresa
  de la misma organización ni otra organización.

La publicación entrega el mensaje **en el panel**, no por correo ni WhatsApp.
No crea cupones, no modifica la siguiente cuota, no crea un pedido y no
aplica a compradores particulares sin comercio vinculado en Central. El
descuento mostrado es una propuesta. Para una oferta vigente, aclarar en las
condiciones la licencia, periodicidad y base; el canje automático requiere
elegibilidad transaccional y la integración de pago por separado.

## Habilitación controlada

1. Aplicar los prerrequisitos habituales de Central y la migración 032. Aplicar
   `postgres:commercial:apply --targeted-commercial-offers`. Obtener el hash
   exacto con el mismo comando y `--manifest`.
2. Solo en **PREPRODUCTION**, con los paneles GLOBAL y BUSINESS provisionados,
   configurar `CENTRAL_TARGETED_OFFERS_ENABLED=1` y
   `CENTRAL_TARGETED_OFFERS_MIGRATION_SHA256` con el hash registrado. La
   aplicación no habilita este flujo en producción.
3. Validar inicio de sesión MFA en ambos roles, publicar y retirar únicamente
   para un comercio de prueba, confirmar el aislamiento y comprobar que no
   se altera el carrito, los recibos ni la autoridad de activación.
4. Para revertir la habilitación, apagar el indicador. No borrar la tabla ni
   el historial en un rollback operativo.

La prueba física aísla la parte de persistencia en PostgreSQL, usa el rol real
de Central y una autoridad GLOBAL inyectada: no acredita el login WebAuthn
de un despliegue. La certificación SMTP/pago y la automatización de campañas
quedan fuera de este corte.

También hay una prueba independiente de inicio de sesión sin dobles de
autoridad: `targeted-offers-browser-mfa-physical.test.ts`. Usa las rutas de
ambos paneles mediante TLS y sesiones de cookies/CSRF reales, con cuentas y
autenticadores efímeros. Comprueba publicación GLOBAL, lectura BUSINESS,
exclusión de otra empresa, retiro, cierre de sesión y ninguna cotización
o pago nuevo fuera de los registros semilla de renovación. Solo admite un PostgreSQL desechable en loopback con el nombre de base
y puerto que exige el modo aislado de Central; recibe
`TARGETED_MFA_TEST_ADMIN_URL` y `TARGETED_MFA_TEST_RUNTIME_URL`. Requiere las
migraciones de identidad, roles, límite de login 036 y ofertas 045. No equivale
a una certificación de un despliegue externo.

Se comprobó además el recorrido en Chromium con el renderer compilado:
pasos de autenticación con autenticadores virtuales enrolados solo para la
prueba, publicación del 15 %, lectura en el panel empresarial a 390 px y
retiro desde Superadministración. La prueba detectó que la invocación nativa
de `fetch` del cliente BUSINESS perdía su receptor válido y no permitía
iniciar sesión en Chromium; se corrigió el transporte sin cambiar cookies,
permisos ni MFA. La regresión tiene prueba unitaria.

## Campañas con audiencia y alertas

La migración 046 conserva las ofertas individuales anteriores. En PREPRODUCTION,
aplicar `postgres:commercial:apply --commercial-offer-campaigns` después de 045;
configurar `CENTRAL_OFFER_CAMPAIGNS_ENABLED=1` y el hash de 046 en
`CENTRAL_OFFER_CAMPAIGNS_MIGRATION_SHA256`, conservando las condiciones de 045.
La nueva sección no opera en producción ni se monta sin ambas verificaciones.

En «Campañas y ofertas privadas», el superadministrador elige un comercio,
varios comercios por nombre o todos los activos. Revisa nombres, cantidad,
descuento, vigencia y condiciones antes de confirmar. «Todos» es privado y
significa solo los comercios activos en la confirmación; no se añaden futuros
negocios. El límite operativo es 250 por publicación. Si se supera o cambia
la audiencia/condición de una vista previa, se rechaza sin publicación parcial.
El servidor confirma una instantánea, escribe todos los destinatarios en una
transacción, protege el reintento con el mismo identificador y permite el
retiro de la campaña completa. El historial conserva autor, fecha y alcance.

El administrador ve «Alertas comerciales» y un contador de ofertas sin leer.
Se actualiza al entrar, volver a la pestaña y cada 30 segundos mientras está
visible. Marcar una oferta como leída solo afecta a esa membresía. Una oferta
retirada o vencida deja de contar. No hay email, WhatsApp ni notificación
del sistema con el navegador cerrado. La página pública de Descuentos
orienta hacia el panel privado y no muestra porcentajes de campañas.
No se aplican descuentos a próximos cobros ni se generan pagos.

Validación aislada: autenticación WebAuthn por HTTPS, migración aplicada y
reintentada, campaña para uno, varios y todos, aislamiento entre empresas y
organizaciones, cambios de audiencia rechazados, lecturas individuales y
retiro. Chromium comprobó la vista previa del superadministrador y la alerta
automática del administrador a 390 px sin actualizar manualmente, junto con
marcar como leída y retirar. No hubo cobros ni envíos externos.

## Aceptación y límite del cobro

Con 047 aplicada, `CENTRAL_OFFER_ACCEPTANCES_ENABLED=1` y su checksum en
`CENTRAL_OFFER_ACCEPTANCES_MIGRATION_SHA256` (solo PREPRODUCTION, requiere 046),
el administrador puede pulsar «Obtener oferta» y confirmar sin pagar.
El registro guarda la membresía, el actor y la hora; es único por oferta y
comercio. El historial GLOBAL permite ver qué comercios aceptaron. La
confirmación no crea cotización ni recaudo. Si la oferta aceptada se vence
o se retira, queda visible como historial, no como oferta cobrable.
Las filas anteriores al soporte de campañas no se convierten en descuentos.

**No conectar la aceptación a la cotización de alta existente.** En
`SubscriptionQuoteContracts` la cotización actual arranca `service_from` en la
creación y la emisión crea otra licencia desde el pago. No representa un
periodo de renovación vinculado a una licencia vigente. Usarla como renovación
podría superponer periodos, alterar activaciones o descontar una compra
distinta. Las condiciones de la campaña aún son texto y no constituyen reglas
de elegibilidad de cobro.

Para cerrar la renovación: vincular licencia, comercio, plan, nuevo periodo y
fecha límite a una regla estructurada (base del descuento, exclusiones y manejo
de varias ofertas). Validar aceptación y fecha antes de abrir el recaudo.
Reservar el beneficio por periodo y reconciliar el monto real con el precio
final congelado. Mostrar precio normal, descuento y total antes de pagar;
mostrar «Aplicado» solo tras confirmar el recaudo por un canal autorizado.
Certificar también vencimiento, reintentos, liberación de una reserva impaga,
activaciones y que el periodo nuevo avance desde el vencimiento, no se solape
con el anterior.

### Consulta de renovación desde una oferta aceptada

«Consultar descuento de renovación» está disponible bajo una oferta de pronto
pago aceptada y activa. Usa la misma sesión BUSINESS, límites de solicitudes,
CSRF y políticas de acceso al comercio. Central busca una sola licencia
recurrente vigente o que aún esté en su fecha de vencimiento (Bogotá),
vinculada a su cotización y a su pago original confirmado. Si hay varias
licencias posibles, una licencia comercial no vinculada a este flujo, o falta
un precio válido, no devuelve un importe asumido.

La estimación repite la configuración y la tarifa del contrato original. El
porcentaje se calcula en centavos sobre la licencia base, sin descontar cajas
adicionales ni soporte; se redondea al centavo inferior. El límite informativo
es el menor entre el vencimiento de la oferta y el inicio del día posterior al
vencimiento de la licencia en Bogotá. No interpreta condiciones de texto, no
fija una nueva tarifa ni genera una promesa de cobro. Muestra importe normal,
descuento estimado, total y fecha límite.

El alcance es de solo lectura y se mantiene bajo la habilitación de 047 en
PREPRODUCTION. Las pruebas con PostgreSQL desechable y sesión WebAuthn sobre
HTTPS cubren oferta sin licencia, estimación exacta, empresas ajenas, oferta
retirada y licencias ambiguas; las dos cotizaciones y pagos semilla no cambian
y no se generan nuevos. No se activan pagos de renovación: el cobro requiere
el vínculo persistente al nuevo periodo, regla de elegibilidad estructurada y
continuidad del artefacto firmado de la caja. La activación existente devuelve
el artefacto anterior cuando ya está activo; cambiar solo la fecha en Central
no renueva ese artefacto.

### Reserva de descuento por licencia y periodo (048)

El administrador que ya aceptó la oferta puede guardar el descuento para el
siguiente periodo con «Reservar descuento para este periodo». Central vuelve a
leer la oferta vigente, el comercio, la licencia recurrente y la cotización
original pagada. El siguiente periodo comienza en el vencimiento registrado,
no el día en que se pide la renovación. El motor congela el precio normal,
el descuento sobre la base y el total. Repetir devuelve el mismo recibo; si
otra oferta sigue reservada para ese mismo periodo, no se apilan los descuentos.
La evidencia no se sobrescribe ni se borra por retiro. Vencimiento y retiro
invalidan la reserva anterior a efectos de nuevas solicitudes.

El paso se habilita únicamente en PREPRODUCTION con
`CENTRAL_RENEWAL_RESERVATIONS_ENABLED=1`, la aceptación 047 habilitada y
el checksum aplicado de `048_subscription_renewal_reservations` en
`CENTRAL_RENEWAL_RESERVATIONS_MIGRATION_SHA256`. El CLI usa
`--subscription-renewal-reservations`. Desactivar la bandera no borra evidencia.

La reserva **no** es un recaudo: el estado es `NOT_REQUESTED`. No llama a
FACTUS Pay, no crea un pago y no cambia la fecha de la licencia. La tabla de
activaciones actual exige una sola activación pendiente/activa por instalación
y mantiene inmutable el artefacto emitido. La renovación debe usar una versión
firmada que reemplace la anterior sin revocar la caja durante la transición.
Solo se debe habilitar pago cuando se pruebe ese reemplazo y el cruce con el
importe confirmado en el siguiente periodo.

### Continuidad local del permiso firmado

El Servicio Local puede preparar una versión futura firmada junto al permiso
instalado. No reemplaza el permiso vigente al descargarla y no acusa como
recibida una versión que aún no autoriza operaciones. Las lecturas de
capacidad y módulos solo consideran el sucesor desde su fecha de inicio,
aunque Caja se haya reiniciado o no tenga conexión en ese momento. Se usa
exclusivamente la confianza ya instalada. El sucesor debe extender el
vencimiento, sin hueco, y mantener licencia, comercio, dispositivo, plan,
entitlements y cajas. Una firma inválida no desplaza el permiso actual.
Después de aceptar la versión superior se conserva la protección contra
retroceso y no se levantan suspensiones ni revocaciones. La descarga
serializa las escrituras del archivo dentro del Servicio Local.

Verificado en SQLite y permisos locales con dos artefactos Ed25519, fecha
controlada, reinicio y sin descarga en el momento del cambio. El callback
Android mantiene la caja anterior si aún pasa la autorización local, sin
confirmar la versión futura. El punto de lectura es compartido, pero no se
probó la entrega automática en una instalación Windows enrolada. Central
todavía no emite ese sucesor a partir de un pago de renovación conciliado:
ningún cobro de renovación se habilita con este cambio.

### Renovación por transferencia verificada (049)

Modo piloto, únicamente PREPRODUCTION: `CENTRAL_RENEWAL_COLLECTION_ENABLED=1`,
048 habilitada y la migración `049_subscription_renewal_collection` registrada
con `CENTRAL_RENEWAL_COLLECTION_MIGRATION_SHA256`. El CLI usa
`--subscription-renewal-collection`. El superadministrador usa la reserva para
preparar una cotización manual de la renovación. Por diseño no abre un QR ni
hace llamadas a FACTUS para este flujo. El total se toma de la reserva; el
operador verifica la transferencia en la cuenta receptora con MFA. Un
comprobante presentado por el cliente no confirma nada.

Central confirma el pago y amplía la misma licencia en una transacción. No
crea un alta, rechaza otro importe y evita reaplicar el mismo abono a una
renovación. Los estados de cuenta y los permisos no se simulan en producción.
El panel del comercio muestra «Descuento aplicado» solo después del asiento
confirmado. Con la posesión real de la credencial de dispositivo, Central
entrega una versión firmada sucesora para la activación existente, conservando
las cajas y derechos anteriores. El Servicio Local puede pasar al sucesor
preparado aunque se reinicie sin conexión en el corte.

La prueba aislada une la sesión GLOBAL y BUSINESS, PostgreSQL, evidencia de
consignación de prueba, una firma Ed25519 del emisor y la autorización de Caja
en SQLite. No implica que el banco haya recibido dinero. Quedan fuera la
pasarela automática, la entrega automática en Windows instalable, la
conciliación de recaudos tardíos o una cotización de renovación vencida, el
portal de referidos y el paso de piloto a producción.
