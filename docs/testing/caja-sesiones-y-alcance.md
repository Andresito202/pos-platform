# Caja y revisión de transferencias

La prueba `Caja cobra en dos transferencias con aprobación manual y saldo persistido` en [Electron](../../apps/pos-desktop/e2e/real-channel.spec.ts) utiliza procesos, conexiones y sesiones distintos para Caja y Supervisión. El [servicio de prueba](../../apps/pos-local-service/e2e-host/real-service-host.ts) emite las aserciones con claves efímeras. Las asignaciones reproducen los permisos de los perfiles existentes. Una tercera identidad tiene permisos de revisión únicamente en otra sucursal. Se usan SQLite y datos sintéticos.

El total, el abonado confirmado y el saldo pendiente se presentan en COP. Los valores de transporte e idempotencia conservan escala seis. La misma venta de prueba pasa por guardar y recuperar el carrito antes del pago parcial y el cierre.

La operación `audit.event.list` lee exclusivamente fecha, secuencia, códigos y clase de actor en `local_operation_audit`; el servicio fija empresa, sucursal y dispositivo y evalúa `AUDIT_EVENT_READ` para cada página. Los reportes identifican la empresa y la sucursal que fija ese mismo servicio, mantienen el alcance de instalación y conservan los grants de Reporting de Central. La exportación vuelve a comprobar los permisos en el servidor.

El build Android reutiliza exclusivamente la [entrada ARM64 de Node.js ya revisada contra el índice firmado](https://github.com/Andresito202/pos-platform/actions/runs/47335305876/job/145049031082). El resto del lock, el keyring, el origen y los controles de firma permanecen iguales. No se incorpora funcionalidad QR.
