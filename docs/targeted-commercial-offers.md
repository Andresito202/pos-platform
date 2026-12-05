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
exclusión de otra empresa, retiro, cierre de sesión y cero cotizaciones o
pagos. Solo admite un PostgreSQL desechable en loopback con el nombre de base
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
