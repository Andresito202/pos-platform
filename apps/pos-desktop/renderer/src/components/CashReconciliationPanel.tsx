import { useEffect, useState } from "react";
import { AdminMetricsGetResultSchema, type AdminMetricsGetResult } from "@pos-platform/contracts";
import { formatScale6Display } from "../money-display.js";
import { callCommercial } from "../pos-service.js";

const when = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" });

export function CashReconciliationPanel(): React.JSX.Element {
  const [rows, setRows] = useState<NonNullable<AdminMetricsGetResult["cash_reconciliations"]> | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    setRows(null);
    setError(false);
    void callCommercial<AdminMetricsGetResult>("admin.metrics.get", { include_cash_reconciliations: true }).then((response) => {
      if (!live) return;
      const result = AdminMetricsGetResultSchema.safeParse(response.result);
      if (response.status !== "SUCCEEDED" || !result.success || result.data.cash_reconciliations === undefined) {
        setError(true);
        return;
      }
      setRows(result.data.cash_reconciliations);
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [revision]);

  return <section className="pos-admin-panel" aria-labelledby="cash-reconciliation-heading">
    <header className="pos-admin-header">
      <div><h2 id="cash-reconciliation-heading">Arqueos de caja</h2>
        <p>Últimos 25 cierres registrados en este equipo. Los conteos originales no se editan desde aquí.</p></div>
      <button type="button" onClick={() => setRevision(n => n + 1)} disabled={rows === null && !error}>Actualizar arqueos</button>
    </header>
    {error ? <p role="alert">No se pudo consultar el arqueo. Comprueba tu permiso o intenta de nuevo.</p>
      : rows === null ? <p role="status">Consultando arqueos…</p>
      : rows.length === 0 ? <p role="status">Todavía no hay cierres en este equipo.</p>
      : <div className="pos-admin-audit-table">
        <table><caption>Cierres de esta caja y sucursal</caption>
          <thead><tr><th scope="col">Caja</th><th scope="col">Fecha de cierre</th><th scope="col">Esperado</th><th scope="col">Declarado</th><th scope="col">Diferencia</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.shift_id}>
            <th scope="row">{row.cash_register_code}</th>
            <td>{when.format(new Date(row.closed_at))}</td>
            <td>{formatScale6Display(row.expected_cash)} {row.currency_code}</td>
            <td>{formatScale6Display(row.counted_amount)} {row.currency_code}</td>
            <td>{formatScale6Display(row.difference_amount)} {row.currency_code}{row.difference_amount.startsWith("-") ? " · Faltante" : row.difference_amount === "0.000000" ? " · Cuadra" : " · Sobrante"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}
