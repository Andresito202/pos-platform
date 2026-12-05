import { useRef, useState } from "react";
import { TargetedOfferPublishSchema, TargetedOfferScopeSchema, uuidV7, type TargetedOfferPublish, type TargetedOfferScope } from "@pos-platform/contracts";
import { PlatformRequestError, type PlatformClient } from "../platform-client.js";
import { TargetedOfferDisplay } from "./TargetedOfferDisplay.js";

type Props = { client: Pick<PlatformClient,"targetedOffers"|"publishTargetedOffer"|"revokeTargetedOffer"> };
type Loaded = { scope: TargetedOfferScope; data: Awaited<ReturnType<Props["client"]["targetedOffers"]>> };
export function PlatformTargetedOffers({ client }: Props): React.JSX.Element {
  const [loaded,setLoaded]=useState<Loaded|null>(null),[busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(""),[error,setError]=useState("");
  const [pending,setPending]=useState<TargetedOfferPublish|null>(null),[revoking,setRevoking]=useState<string|null>(null);
  const running=useRef(false);
  async function run(action:()=>Promise<void>){
    if(running.current)return;
    running.current=true;setBusy(true);setError("");setNotice("");
    try {await action();}
    catch(e){
      setError(e instanceof PlatformRequestError && e.status===404
        ? "No se encontró el comercio o la oferta para esas referencias."
        : "No se confirmó la operación. Revisa el comercio, la vigencia y tus permisos.");
    } finally {running.current=false;setBusy(false);}
  }
  async function publish(offer:TargetedOfferPublish,scope:TargetedOfferScope,form?:HTMLFormElement){
    setPending(offer);
    try {
      const data=await client.publishTargetedOffer(offer);
      setLoaded({scope,data});setPending(null);form?.reset();
      setNotice("Oferta publicada en el panel de este comercio. No se generó ningún cobro.");
    } catch(e) {
      if(!pending && e instanceof PlatformRequestError && e.status>=400 && e.status<500)setPending(null);
      throw e;
    }
  }
  return <details className="pos-admin-surface">
    <summary>Ofertas para un comercio</summary>
    <p>Publica una propuesta privada por pronto pago u oferta especial, sin cambiar el saldo ni emitir un cobro.</p>
    <form className="pos-form-grid" onChange={()=>{setLoaded(null);setRevoking(null);}} onSubmit={event=>{
      event.preventDefault();const values=new FormData(event.currentTarget);
      const scope=TargetedOfferScopeSchema.safeParse({tenantId:values.get("tenant"),companyId:values.get("company")});
      if(!scope.success){setError("Verifica las referencias de la organización y del comercio.");return;}
      void run(async()=>setLoaded({scope:scope.data,data:await client.targetedOffers(scope.data)}));
    }}>
      <label>Referencia de organización<input name="tenant" maxLength={36} required disabled={busy||pending!==null}/></label>
      <label>Referencia de comercio<input name="company" maxLength={36} required disabled={busy||pending!==null}/></label>
      <button disabled={busy||pending!==null}>Consultar comercio</button>
    </form>
    {loaded && <section aria-label="Ofertas del comercio">
      <h3>{loaded.data.companyName}</h3>
      <form className="pos-form-grid" onSubmit={event=>{
        event.preventDefault();
        const form=event.currentTarget,values=new FormData(form);
        if(values.get("confirmed")!=="on")return;
        const date=String(values.get("expiry"));
        const expires=new Date(date+"-05:00");
        if(!Number.isFinite(expires.getTime())||expires.getTime()<=Date.now()){setError("Elige una fecha y hora futuras.");return;}
        const parsed=TargetedOfferPublishSchema.safeParse({
          ...loaded.scope,id:uuidV7(),kind:values.get("kind"),title:values.get("title"),terms:values.get("terms"),
          discountPercent:Number(values.get("discount")),expiresAt:expires.toISOString(),
        });
        if(!parsed.success){setError("Revisa el nombre, las condiciones y el descuento.");return;}
        void run(()=>publish(parsed.data,loaded.scope,form));
      }}>
        <label>Tipo<select name="kind" disabled={busy||pending!==null}><option value="EARLY_PAYMENT">Pronto pago</option><option value="SPECIAL_OFFER">Oferta especial</option></select></label>
        <label>Nombre<input name="title" minLength={3} maxLength={100} required disabled={busy||pending!==null}/></label>
        <label>Porcentaje<select name="discount" disabled={busy||pending!==null}><option value="5">5 %</option><option value="10">10 %</option><option value="15">15 %</option></select></label>
        <label>Vence (hora de Colombia, máximo 90 días)<input name="expiry" type="datetime-local" required disabled={busy||pending!==null}/></label>
        <label>Condiciones para el comercio<textarea name="terms" minLength={8} maxLength={1200} required disabled={busy||pending!==null}/></label>
        <label><input type="checkbox" name="confirmed" required disabled={busy||pending!==null}/> Confirmo que la oferta es para {loaded.data.companyName}</label>
        <button disabled={busy||pending!==null}>Publicar para este comercio</button>
      </form>
      {pending && <button type="button" disabled={busy} onClick={()=>void run(()=>publish(pending,loaded.scope))}>Reintentar la misma publicación</button>}
      {!loaded.data.offers.length && <p>Este comercio aún no tiene ofertas.</p>}
      <ul>{loaded.data.offers.map(offer=><li key={offer.id} className="pos-admin-surface">
        <TargetedOfferDisplay offer={offer}/>
        {offer.status==="ACTIVE" && (revoking===offer.id ? <>
          <button type="button" disabled={busy||pending!==null} onClick={()=>void run(async()=>{
            const data=await client.revokeTargetedOffer(loaded.scope,offer.id);
            setLoaded({scope:loaded.scope,data});setRevoking(null);setNotice("Oferta retirada del panel del comercio.");
          })}>Confirmar retiro</button>
          <button type="button" disabled={busy} onClick={()=>setRevoking(null)}>Cancelar</button>
        </> : <button type="button" disabled={busy||pending!==null} onClick={()=>setRevoking(offer.id)}>Retirar oferta</button>)}
      </li>)}</ul>
    </section>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  </details>;
}
