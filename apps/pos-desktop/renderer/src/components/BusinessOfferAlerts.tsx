import { useCallback,useEffect,useRef,useState } from "react";
import type { BusinessClient } from "../business-client.js";
import { OfferRenewalEstimate } from "./OfferRenewalEstimate.js";
import { TargetedOfferDisplay } from "./TargetedOfferDisplay.js";

export function BusinessOfferAlerts({client}:{client:Pick<BusinessClient,"offerAlerts"|"acknowledgeOffer"|"acceptOffer"|"hasOfferCampaigns"|"previewOfferRenewal"|"reserveOfferRenewal"|"hasRenewalReservations">}):React.JSX.Element{
  type Alerts=Awaited<ReturnType<typeof client.offerAlerts>>;
  const [value,setValue]=useState<Alerts|null>(null),[error,setError]=useState(false);
  const [busy,setBusy]=useState(false),[accepting,setAccepting]=useState<string|null>(null);
  const [acceptNotice,setAcceptNotice]=useState("");
  const request=useRef<AbortController|null>(null),panel=useRef<HTMLDetailsElement|null>(null);
  const load=useCallback(async(id?:string,accept=false)=>{
    if(request.current||!client.hasOfferCampaigns)return;
    const abort=new AbortController();request.current=abort;setBusy(true);
    try{
      const next=await (id ? (accept ? client.acceptOffer(id,abort.signal) : client.acknowledgeOffer(id,abort.signal)):client.offerAlerts(abort.signal));
      if(!abort.signal.aborted&&accept){
        const saved=next.offers.find(offer=>offer.id===id&&offer.acceptedAt);
        if(!saved)throw Error("Acceptance not confirmed");
        setAccepting(null);
        setAcceptNotice("Oferta aceptada. El descuento todavía no se ha aplicado a un cobro.");
      }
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
  const acceptedDate=new Intl.DateTimeFormat("es-CO",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Bogota"});
  return <section className="pos-admin-surface pos-offer-alerts" aria-label="Alertas comerciales">
    <div role="status" aria-live="polite">{unread===1?"Tienes 1 oferta nueva sin leer.":unread>1?`Tienes ${unread} ofertas nuevas sin leer.`:""}</div>
    {unread>0&&<button type="button" onClick={()=>{if(panel.current)panel.current.open=true;}}>Ver ofertas nuevas</button>}
    {error&&<p role="alert">No se confirmó la operación. Actualiza y revisa si la oferta sigue vigente.</p>}
    {acceptNotice&&<p role="status">{acceptNotice}</p>}
    <details ref={panel}>
      <summary>Ofertas para tu comercio{unread>0?` (${unread} sin leer)`:""}</summary>
      <p>Estas propuestas no generan ni modifican cobros automáticamente.</p>
      <button type="button" disabled={busy} onClick={()=>void load()}>Actualizar ofertas</button>
      {value?.offers.length===0&&<p>No hay ofertas vigentes para tus comercios autorizados.</p>}
      {!!value?.offers.length&&<ul>{value.offers.map(offer=><li className="pos-admin-surface" key={offer.id}>
        {offer.unread&&<strong>Nueva</strong>}<TargetedOfferDisplay offer={offer}/>
        {offer.renewalAppliedAt&&<p><strong>Descuento aplicado</strong> · Pago verificado el {acceptedDate.format(new Date(offer.renewalAppliedAt))} (Colombia).</p>}
        {!offer.renewalAppliedAt&&offer.acceptedAt&&<p><strong>Aceptada</strong> · {acceptedDate.format(new Date(offer.acceptedAt))} (Colombia). No aplicada a un cobro.</p>}
        {!offer.renewalAppliedAt&&offer.acceptedAt&&offer.status==="ACTIVE"&&offer.kind==="EARLY_PAYMENT"&&<OfferRenewalEstimate client={client} id={offer.id}/>}
        {offer.canAccept&&(accepting===offer.id?<div className="pos-admin-audit-actions">
          <p>Al obtenerla registras tu aceptación. No se realizará un cobro.</p>
          <button type="button" disabled={busy} onClick={()=>void load(offer.id,true)}>Confirmar aceptación</button>
          <button type="button" disabled={busy} onClick={()=>setAccepting(null)}>Cancelar</button>
        </div>:<button type="button" disabled={busy} onClick={()=>{setAcceptNotice("");setAccepting(offer.id);}}>Obtener oferta</button>)}
        {offer.unread&&<button type="button" disabled={busy} onClick={()=>void load(offer.id)}>Marcar como leída</button>}
      </li>)}</ul>}
    </details>
  </section>;
}
