import { useEffect, useRef, useState } from "react";
import { formatCopPesos, type OfferRenewalReservation, type OfferRenewalPreview } from "@pos-platform/contracts";
import type { BusinessClient } from "../business-client.js";

const localDate=new Intl.DateTimeFormat("es-CO",{dateStyle:"medium",timeZone:"America/Bogota"});
const localTime=new Intl.DateTimeFormat("es-CO",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Bogota"});
const money=(minor:number)=>`$ ${formatCopPesos(minor)} COP`;

export function OfferRenewalEstimate({client,id}:{client:Pick<BusinessClient,"previewOfferRenewal"|"reserveOfferRenewal"|"hasRenewalReservations">;id:string}){
  const [result,setResult]=useState<OfferRenewalPreview|null>(null);
  const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
  const [reserved,setReserved]=useState<OfferRenewalReservation|null>(null),[reservationError,setReservationError]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();},[]);
  async function load(){
    if(active.current)return;
    const abort=new AbortController();
    active.current=abort;setBusy(true);setFailed(false);setResult(null);setReserved(null);setReservationError(false);
    try{const value=await client.previewOfferRenewal(id,abort.signal);if(!abort.signal.aborted)setResult(value);}
    catch{if(!abort.signal.aborted)setFailed(true);}
    finally{if(active.current===abort){active.current=null;if(!abort.signal.aborted)setBusy(false);}}
  }
  async function reserve(){
    if(active.current||result?.status!=="PREVIEW")return;
    const abort=new AbortController();
    active.current=abort;setBusy(true);setReservationError(false);
    try {const value=await client.reserveOfferRenewal(id,abort.signal);if(!abort.signal.aborted)setReserved(value);}
    catch {if(!abort.signal.aborted)setReservationError(true);}
    finally {if(active.current===abort){active.current=null;if(!abort.signal.aborted)setBusy(false);}}
  }
  return <div>
    <button type="button" onClick={()=>void load()} disabled={busy}>{busy?"Consultando…":"Consultar descuento de renovación"}</button>
    <div aria-live="polite">
      {failed&&<p>No pudimos consultar el descuento. Intenta de nuevo.</p>}
      {result?.status==="NO_ELIGIBLE_LICENSE"&&<p>No encontramos una licencia vigente que se pueda cotizar con esta oferta.</p>}
      {result?.status==="REVIEW_REQUIRED"&&<p>Esta oferta requiere revisión antes de cotizar la renovación.</p>}
      {result?.status==="PREVIEW"&&<section aria-label="Estimación de renovación">
        <p><strong>{result.planName}</strong> · {result.billingModel==="MONTHLY"?"Mensual":"Anual"} · Vence el {localDate.format(new Date(result.dueAt))}</p>
        <dl>
          <dt>Precio de referencia</dt><dd>{money(result.regularMinor)}</dd>
          <dt>Descuento estimado sobre la licencia</dt><dd>{money(result.discountMinor)}</dd>
          <dt>Total estimado</dt><dd>{money(result.estimatedTotalMinor)}</dd>
        </dl>
        <p>La oferta se puede considerar hasta antes de {localTime.format(new Date(result.eligibleUntilExclusive))} (hora de Colombia).</p>
        <p>Estimación con la tarifa y configuración anteriores. No es un cobro ni un descuento aplicado.</p>
        {client.hasRenewalReservations&&reserved===null&&<button type="button" disabled={busy} onClick={()=>void reserve()}>Reservar descuento para este periodo</button>}
        {reservationError&&<p role="alert">No se confirmó la reserva. La oferta puede haber vencido o el periodo ya puede tener otra oferta.</p>}
        {reserved&&<>
          <p role="status"><strong>Descuento reservado, sin cobro.</strong> Periodo del {localDate.format(new Date(reserved.periodStart))} al {localDate.format(new Date(reserved.periodEnd))}. Total reservado: {money(reserved.totalMinor)}.</p>
          <details><summary>Referencias para tramitar la renovación</summary>
            <p>Oferta: {reserved.offerId}</p><p>Licencia: {reserved.licenseId}</p>
          </details>
        </>}
      </section>}
    </div>
  </div>;
}
