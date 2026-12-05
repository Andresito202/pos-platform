import { useEffect, useState } from "react";
import { AuditEventListResultSchema, type AuditEventListResult } from "@pos-platform/contracts";
import { callCommercial } from "../pos-service.js";

/**
 * Local SUPERADMINISTRADOR / AUDIT_EVENT_READ surface recovered for NSIS live auth.
 * Intentionally excludes commercial admin.metrics, platform licensing, and FACTUS.
 * Local SUPERADMINISTRADOR ≠ GLOBAL PLATFORM_OWNER ≠ ADMINISTRADOR BUSINESS.
 */
export function LocalAdministrativeAuditPanel(): React.JSX.Element {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<AuditEventListResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const limit = 25;
  useEffect(() => {
    let active = true;
    setPage(null);
    setFailed(false);
    void callCommercial<AuditEventListResult>("audit.event.list", {
      query: "", action_code: null, resource_type: null, actor_type: null, from: null, to: null, limit, offset,
    }).then(response => {
      const parsed = AuditEventListResultSchema.safeParse(response.result);
      if (!active) return;
      if (response.status !== "SUCCEEDED" || !parsed.success || parsed.data.outcome !== "FOUND") setFailed(true);
      else setPage(parsed.data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [offset, revision]);
  return (
    <section className="pos-admin-panel" data-testid="admin-panel-audit">
      <header className="pos-admin-header">
        <div>
          <span className="pos-admin-eyebrow">AUDITORÍA</span>
          <h2>Registro de actividad</h2>
          <p>Consulta las acciones registradas en este equipo.</p>
        </div>
        <span className="pos-scope-chip">
          Superadministración de este equipo
        </span>
      </header>

      <section className="pos-admin-surface" aria-label="Registro de auditoría">
        <h3>Registro de auditoría</h3>
        {failed ? <p role="alert">No se pudo consultar el registro.</p> : page === null ? <p role="status">Consultando eventos…</p> : page.events.length === 0 ? <p>Sin eventos en esta página.</p> : (
          <table><thead><tr><th>Fecha</th><th>Acción</th><th>Recurso</th><th>Actor</th></tr></thead>
            <tbody>{page.events.map(event => <tr key={event.sequence}><td>{event.created_at}</td><td>{event.action_code}</td><td>{event.resource_type}</td><td>{event.actor_type}</td></tr>)}</tbody>
          </table>
        )}
        <button type="button" onClick={() => { setOffset(0); setRevision(value => value + 1); }}>Actualizar eventos</button>
        <button type="button" disabled={offset === 0} onClick={() => setOffset(value => value - limit)}>Anterior</button>
        <button type="button" disabled={!page?.has_more || offset + limit > 100000} onClick={() => setOffset(value => value + limit)}>Siguiente</button>
      </section>

    </section>
  );
}
