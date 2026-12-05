import { useRef, useState } from "react";
import type { TargetedOfferRow } from "@pos-platform/contracts";
import type { BusinessClient } from "../business-client.js";
import { TargetedOfferDisplay } from "./TargetedOfferDisplay.js";

export function BusinessTargetedOffers({ client }: { client: Pick<BusinessClient,"targetedOffers"> }): React.JSX.Element {
  const [offers,setOffers]=useState<TargetedOfferRow[]|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(false);
  const running=useRef(false);
  async function refresh() {
    if(running.current)return;
    running.current=true;setBusy(true);setError(false);setOffers(null);
    try {setOffers((await client.targetedOffers()).offers);}
    catch {setError(true);}
    finally {running.current=false;setBusy(false);}
  }
  return <details className="pos-admin-surface" onToggle={event=>{if(event.currentTarget.open)void refresh();}}>
    <summary>Ofertas para tu comercio</summary>
    <p>Consulta condiciones y vigencia. Una oferta aquí no genera ni reduce un cobro automáticamente.</p>
    <button type="button" disabled={busy} onClick={()=>void refresh()}>{busy?"Consultando…":"Actualizar ofertas"}</button>
    {error && <p role="alert">No pudimos consultar las ofertas. Verifica que tu sesión siga vigente.</p>}
    {offers?.length===0 && <p role="status">No hay ofertas vigentes para tus comercios autorizados.</p>}
    {!!offers?.length && <ul>{offers.map(offer=><li key={offer.id} className="pos-admin-surface"><TargetedOfferDisplay offer={offer}/></li>)}</ul>}
  </details>;
}
