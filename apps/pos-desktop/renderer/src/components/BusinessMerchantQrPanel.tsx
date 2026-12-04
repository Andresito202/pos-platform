import { useState } from "react";
import type { BusinessClient } from "../business-client.js";

type Props = { client: BusinessClient; busy: boolean; run: (work: () => Promise<void>) => Promise<void> };
export function BusinessMerchantQrPanel({client, busy, run}: Props): React.JSX.Element {
  const [rows, setRows] = useState<Awaited<ReturnType<BusinessClient["merchantDestinations"]>> | null>(null);
  async function refresh() {
    setRows(null);
    setRows(await client.merchantDestinations());
  }
  return <section aria-label="Destinos QR de la empresa">
    <h3>Destinos QR de la empresa</h3>
    <button disabled={busy} onClick={() => void run(refresh)}>Consultar destinos QR</button>
    {rows && <>
      <form className="pos-form-grid" onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget, data = new FormData(form);
        const file = data.get("qr");
        if (!(file instanceof File)) return;
        void run(async () => {
          await client.createMerchantQr(String(data.get("label")).trim(), String(data.get("reference")).trim(), file);
          form.reset();
          await refresh();
        });
      }}>
        <label>Nombre del destino<input name="label" required maxLength={80}/></label>
        <label>Referencia del destino<input name="reference" required minLength={4} maxLength={160}/></label>
        <label>QR empresarial Nequi (PNG)<input name="qr" type="file" accept="image/png" required/></label>
        <button disabled={busy}>Guardar borrador</button>
      </form>
      <p>Para cambiar el QR, guarda el nuevo borrador, desactiva el anterior y publica el nuevo.</p>
      <ul>{rows.filter(row => row.kind === "NEQUI_BUSINESS_QR").map(row => <li key={row.id}>
        {row.label} · {row.destination_reference} · {{DRAFT:"Borrador",PUBLISHED:"Publicado",REVOKED:"Desactivado"}[row.status]}
        {row.status !== "REVOKED" && <button disabled={busy} onClick={() => void run(async () => {
          await client.transitionMerchantQr(row.status === "DRAFT" ? "publish" : "revoke", row.id, row.version);
          await refresh();
        })}>{row.status === "DRAFT" ? "Publicar" : "Desactivar"} {row.label}</button>}
      </li>)}</ul>
    </>}
  </section>;
}
