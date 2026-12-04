# Caja y revisión de transferencias

La prueba `Caja cobra en dos transferencias con aprobación manual y saldo persistido` en [Electron](../../apps/pos-desktop/e2e/real-channel.spec.ts) utiliza procesos, conexiones y sesiones distintos para Caja y Supervisión. El [servicio de prueba](../../apps/pos-local-service/e2e-host/real-service-host.ts) emite las aserciones con claves efímeras. Las asignaciones reproducen los permisos de los perfiles existentes. Una tercera identidad tiene permisos de revisión únicamente en otra sucursal. Se usan SQLite y datos sintéticos.

El total, el abonado confirmado y el saldo pendiente se presentan en COP. Los valores de transporte e idempotencia conservan escala seis. La misma venta de prueba pasa por guardar y recuperar el carrito antes del pago parcial y el cierre.
