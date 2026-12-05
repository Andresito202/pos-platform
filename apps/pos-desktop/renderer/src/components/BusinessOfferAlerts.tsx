import { useCallback,useEffect,useRef,useState } from "react";
import type { BusinessClient } from "../business-client.js";
import { TargetedOfferDisplay } from "./TargetedOfferDisplay.js";

export function BusinessOfferAlerts({client}:{client:Pick<BusinessClient,"offerAlerts"|"acknowledgeOffer"|"hasOfferCampaigns">}):React.JSX.Element{
  type Alerts=Awaited<ReturnType<typeof client.offerAlerts>>;
  const [value,setValue]=useState<Alerts|null>(null),[error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  const request=useRef<AbortController|null>(null),panel=useRef<HTMLDetailsElement|null>(null);
  const load=useCallback(async(id?:string)=>{
    if(request.current||!client.hasOfferCampaigns)return;
    const abort=new AbortController();request.current=abort;setBusy(true);
    try{
      const next=await (id ? client.acknowledgeOffer(id,abort.signal):client.offerAlerts(abort.signal));
      if(!abort.signal.aborted){setValue(next);setError(false);}
    }catch{if(!abort.signal.aborted){setError(true);setValue(null);}}
    finally{if(request.current===abort){request.current=null;if(!abort.signal.aborted)setBusy(false);}}
  },[client]);
  useEffect(()=>{
    const refresh=()=>{if(document.visibilityState==="visible")void load();};
    refresh();document.addEventListener("visibilitychange",refresh);
    const interval=window.setInterval(refresh,30000);
    return()=>{document.removeEventListener("visibilitychange",refresh);clearInterval(interval);request.current?.abort();request.current=null;};
  },[load]);
  const unread=value?.unreadCount??0;
  return <section className="pos-admin-surface pos-offer-alerts" aria-label="Alertas comerciales">
    <div role="status" aria-live="polite">{unread===1?"Tienes 1 oferta nueva sin leer.":unread>1?`Tienes ${unread} ofertas nuevas sin leer.`:""}</div>
    {unread>0&&<button type="button" onClick={()=>{if(panel.current)panel.current.open=true;}}>Ver ofertas nuevas</button>}
    {error&&<p role="alert">No pudimos actualizar las alertas. Verifica tu conexión o tu sesión.</p>}
    <details ref={panel}>
      <summary>Ofertas para tu comercio{unread>0?` (${unread} sin leer)`:""}</summary>
      <p>Estas propuestas no generan ni modifican cobros automáticamente.</p>
      <button type="button" disabled={busy} onClick={()=>void load()}>Actualizar ofertas</button>
      {value?.offers.length===0&&<p>No hay ofertas vigentes para tus comercios autorizados.</p>}
      {!!value?.offers.length&&<ul>{value.offers.map(offer=><li className="pos-admin-surface" key={offer.id}>
        {offer.unread&&<strong>Nueva</strong>}<TargetedOfferDisplay offer={offer}/>
        {offer.unread&&<button type="button" disabled={busy} onClick={()=>void load(offer.id)}>Marcar como leída</button>}
      </li>)}</ul>}
    </details>
  </section>;
}
