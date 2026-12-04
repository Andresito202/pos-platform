# QR-001 — Pago QR en tiempo real

## Objetivo

La caja debe poder mostrar un QR estático configurado por el administrador y, cuando un proveedor financiero confirme un ingreso real, mostrar en la pantalla del cajero:

- pago aprobado;
- monto observado;
- identificador/referencia externa;
- identidad del pagador cuando el proveedor la entregue;
- correlación con la venta;
- confirmación sonora únicamente después de la verificación autoritativa.

## Arquitectura implementada

```text
Administrador
   |
   | configuración QR estático
   v
Autoridad de configuración
   |
   v
QR mostrado por Electron
   |
   | cliente escanea QR y paga
   v
Banco / PSP / proveedor financiero
   |
   | webhook / evento autenticado
   v
Central Authority / integración externa
   |
   | evidencia normalizada + idempotencia
   v
Sync central -> Local Service
   |
   | único escritor de Payments/Sales
   v
SQLite local
   |
   v
Electron / pantalla de caja
   |
   +--> pagador + monto + estado
   +--> cha-ching sólo tras aprobación
```

## Regla crítica: QR estático no es autoridad financiera

El contenido del QR sólo identifica el destino configurado. No prueba que el dinero llegó, cuánto llegó ni quién lo envió. Por eso `QrStaticDestinationSchema` sólo representa presentación/configuración.

`QrPaymentObservationSchema` representa evidencia externa y exige `external_transaction_id`, estado, importe, moneda y timestamp. La identidad del pagador es opcional porque depende de las capacidades del proveedor.

## Correlación

La correlación debe ser determinista:

1. proveedor + `external_transaction_id` no visto previamente;
2. estado `APPROVED`;
3. moneda idéntica;
4. importe idéntico al pago pendiente;
5. una sola coincidencia pendiente.

Si existen dos ventas pendientes con el mismo importe, el sistema devuelve `AMBIGUOUS`; nunca elige una arbitrariamente.

Una transacción externa repetida devuelve `DUPLICATE_EXTERNAL_TRANSACTION` y no crea una segunda cobertura.

## Seguridad

- Electron nunca declara que llegó dinero.
- `payment.transfer.confirm` continúa siendo una operación manual y autorizada; no debe reutilizarse como endpoint de webhook.
- El webhook del proveedor debe autenticarse en el servidor central.
- El secreto del proveedor nunca viaja al renderer ni al Local Service.
- La evidencia externa debe deduplicarse antes de mutar Payment/Sale.
- Un pago aprobado con importe incorrecto no completa la venta.
- Un estado `UNKNOWN` nunca produce `CONFIRMED`.

## Estado actual

### Materializado en este bloque

- Contratos tipados de destino QR estático.
- Contrato tipado de observación financiera externa.
- Contrato de resultado de correlación, incluyendo ambigüedad y duplicado.
- Tests de frontera para los contratos.
- Arquitectura explícita que mantiene Electron sin acceso a SQLite.

### Dependencia externa todavía necesaria

La verificación financiera real no puede ser inventada por el POS. Hace falta seleccionar y habilitar un proveedor que entregue una señal verificable para el comercio. Para Colombia, Wompi documenta actualmente `BANCOLOMBIA_QR` como un flujo QR dinámico y eventos `transaction.updated`; eso no equivale a un QR estático de una cuenta bancaria y por tanto no se ha falsificado esa semántica en el código.

La siguiente integración concreta debe implementar un adaptador de proveedor detrás de esta frontera, con webhook autenticado, persistencia de evidencia, correlación y propagación por Sync. Las credenciales reales pertenecen a la instalación del comercio y no al repositorio.

### Operación del QR empresarial desde BUSINESS

Ingresa a Administración de cajas en Central HTTPS con tu cuenta empresarial y autenticador.
En **Destinos QR de la empresa**, pulsa **Consultar destinos QR**. Central determina la empresa mediante
la asignación vigente de propietario o administrador general a nivel de empresa. Una asignación limitada a
sucursal no habilita esta operación. La selección de licencia para administrar cajas es independiente.

Ingresa el nombre, referencia y PNG del QR empresarial Nequi, guarda el borrador y revisa sus datos
antes de pulsar **Publicar**. Para reemplazarlo prepara primero el borrador, desactiva el vigente y publica
el nuevo. Entre ambas operaciones puede faltar el destino. Si Central rechaza el cambio o se pierde la
respuesta, consulta la lista antes de reintentar. Si caducó la autenticación reciente, vuelve a ingresar.

En Caja, actualiza los destinos después de la sincronización. El QR se oculta mientras se consulta la proyección local. Una Caja desconectada puede conservar su última
proyección vigente. Mostrar un QR no confirma una transferencia ni liquida una venta. La validación D-3 usa
Central y almacenamiento de Caja efímeros. La aceptación final requiere una Caja Windows instalada y enrolada
en preproducción.
