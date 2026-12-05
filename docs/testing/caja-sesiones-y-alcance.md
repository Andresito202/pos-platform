# Caja y revisión de transferencias

La prueba `Caja cobra en dos transferencias con aprobación manual y saldo persistido` en [Electron](../../apps/pos-desktop/e2e/real-channel.spec.ts) utiliza procesos, conexiones y sesiones distintos para Caja y Supervisión. El [servicio de prueba](../../apps/pos-local-service/e2e-host/real-service-host.ts) emite las aserciones con claves efímeras. Las asignaciones reproducen los permisos de los perfiles existentes. Una tercera identidad tiene permisos de revisión únicamente en otra sucursal. Se usan SQLite y datos sintéticos. La sesión de Caja no puede confirmar la transferencia en el servicio, no solo en la interfaz.

El total, el abonado confirmado y el saldo pendiente se presentan en COP. Los valores de transporte e idempotencia conservan escala seis. La misma venta de prueba pasa por guardar y recuperar el carrito antes del pago parcial y el cierre.

La operación `audit.event.list` lee exclusivamente fecha, secuencia, códigos y clase de actor en `local_operation_audit`; el servicio fija empresa, sucursal y dispositivo y evalúa `AUDIT_EVENT_READ` para cada página. Los reportes identifican la empresa y la sucursal que fija ese mismo servicio, mantienen el alcance de instalación y conservan los grants de Reporting de Central. La exportación vuelve a comprobar los permisos en el servidor. Esta evidencia cubre los grants de prueba y sus límites en el servicio local; no acredita asignaciones comerciales activas de una empresa real.

El build Android reutiliza exclusivamente la [entrada ARM64 de Node.js ya revisada contra el índice firmado](https://github.com/Andresito202/pos-platform/actions/runs/47335305876/job/145049031082). El resto del lock, el keyring, el origen y los controles de firma permanecen iguales. No se incorpora funcionalidad QR.

## Cobro desde el carrito

**Cobrar** conserva `sale.create` como primer paso. El total del modal viene de la venta
confirmada por el servicio, no del subtotal visible en el carrito. La venta queda abierta
hasta registrar un pago definitivo. Cerrar el modal vuelve al carrito sin cobrar; **Retomar
cobro** conserva el mismo ID. No se libera una reserva al cerrar la interfaz.

- **Efectivo:** aparece primero para perfiles autorizados. Puede ingresarse el valor recibido;
  el contador y el pago parcial quedan en opciones desplegables. Confirmar registra el pago.
- **Transferencia:** el reporte queda pendiente. Caja consulta la aprobación de Supervisión y
  conserva el saldo cuando la cobertura es parcial; el reporte no equivale a un abono.
- **FACTUS Pay:** generar el QR no liquida. El establecimiento necesita el proveedor configurado;
  verificar es una acción aparte y el resultado del servicio decide si se cerró la venta.

Si se perdió una respuesta, se bloquea una nueva operación mientras se reintenta con la misma
clave de idempotencia. El modal no cambia permisos, contratos fiscales ni liquidación.

## Pantallas de trabajo por perfil

`TARGET foundation validation` conserva dos evidencias distintas:

- **Windows:** el ejecutable del escritorio abre la sesión de cada perfil local contra el
  servicio y la base de datos desechable. Las capturas incluyen la navegación real. El
  superadministrador local solo consulta actividad del equipo; no administra empresas ni licencias.
- **Electron en Linux:** el recorrido de venta y las aprobaciones de Supervisión usan el
  canal autenticado y la base de datos; los datos se crean para la prueba. Estas capturas
  muestran el recorrido sin cuentas de comercio ni transferencias bancarias reales.

Inventario busca el producto por su código de barras en el catálogo antes de operar sobre su
presentación. Las referencias internas quedan disponibles para soporte. El resumen solo muestra
cifras que el servicio devuelve para el perfil: un campo no concedido nunca equivale a cero.

La prueba de imagen de Electron verifica que un PNG incrustado se puede mostrar en el ejecutable.
No autentica con FACTUS Pay ni liquida dinero. El sandbox del proveedor conserva su puerta separada.
