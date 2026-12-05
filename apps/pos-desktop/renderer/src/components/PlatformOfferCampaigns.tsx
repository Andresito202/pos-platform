import { useRef,useState } from "react";
import { OfferCampaignDraftSchema,uuidV7,type OfferCampaignDraft,type OfferCampaignPublish } from "@pos-platform/contracts";
import { PlatformRequestError,type PlatformClient } from "../platform-client.js";

type Props={client:Pick<PlatformClient,"campaignDirectory"|"previewCampaign"|"publishCampaign"|"campaignHistory"|"revokeCampaign"|"campaignResponses"|"hasOfferAcceptances">};
type Directory=Awaited<ReturnType<Props["client"]["campaignDirectory"]>>;
type Preview=Awaited<ReturnType<Props["client"]["previewCampaign"]>>;
type History=Awaited<ReturnType<Props["client"]["campaignHistory"]>>["campaigns"];
const key=(x:{tenantId:string;companyId:string})=>x.tenantId+"/"+x.companyId;
const modeLabel={ONE:"Un comercio",SELECTED:"Varios comercios",ALL:"Todos los comercios activos"};
const commerceCount=(n:number)=>n===1?"1 comercio":`${n} comercios`;
const stateLabel={ACTIVE:"Vigente",EXPIRED:"Vencida",REVOKED:"Retirada"};
const dates=new Intl.DateTimeFormat("es-CO",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Bogota"});

export function PlatformOfferCampaigns({client}:Props):React.JSX.Element{
  const [mode,setMode]=useState<"ONE"|"SELECTED"|"ALL">("ONE");
  const [directory,setDirectory]=useState<Directory|null>(null),[selected,setSelected]=useState<string[]>([]);
  const [preview,setPreview]=useState<{draft:OfferCampaignDraft,result:Preview}|null>(null);
  const [pending,setPending]=useState<OfferCampaignPublish|null>(null);
  const [history,setHistory]=useState<History>([]),[revoke,setRevoke]=useState<string|null>(null);
  const [confirmed,setConfirmed]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
  const running=useRef(false);
  const [responses,setResponses]=useState<Awaited<ReturnType<Props["client"]["campaignResponses"]>>|null>(null);
  function invalidate(){setPreview(null);setConfirmed(false);}
  async function run(action:()=>Promise<void>){
    if(running.current)return;
    running.current=true;setBusy(true);setError("");setNotice("");
    try{await action();}
    catch(e){setError(e instanceof PlatformRequestError&&e.status===409
      ?"La audiencia, vigencia o confirmación cambió. Revisa la vista previa."
      :"No se pudo confirmar la operación. Revisa tu conexión y permisos.");}
    finally{running.current=false;setBusy(false);}
  }
  function review(form:HTMLFormElement){
    const data=new FormData(form),date=new Date(String(data.get("expires"))+"-05:00");
    const recipients=(directory?.recipients??[]).filter((row)=>selected.includes(key(row))).map(({tenantId,companyId})=>({tenantId,companyId}));
    const audience=mode==="ALL"?{mode}:mode==="ONE"?{mode,recipient:recipients[0]}:{mode,recipients};
    const valid=OfferCampaignDraftSchema.safeParse({audience,offer:{
      kind:data.get("kind"),title:data.get("title"),terms:data.get("terms"),
      discountPercent:Number(data.get("percent")),expiresAt:Number.isNaN(date.getTime())?null:date.toISOString(),
    }});
    if(!valid.success||date.getTime()<=Date.now()+60000){setError("Selecciona los comercios correctos y completa las condiciones y la vigencia.");return;}
    const draft=valid.data;
    void run(async()=>{const result=await client.previewCampaign(draft);setPreview({draft,result});setConfirmed(false);});
  }
  async function publish(input:OfferCampaignPublish){
    const retry=pending!==null;
    setPending(input);
    try{
      const result=await client.publishCampaign(input);
      setPending(null);invalidate();
      setHistory(rows=>[result,...rows.filter(x=>x.id!==result.id)].slice(0,30));
      setNotice(`Publicación confirmada para ${commerceCount(result.recipientCount)}. No se emitieron cobros.`);
    }catch(e){
      if(!retry&&e instanceof PlatformRequestError&&e.status>=400&&e.status<500){
        setPending(null);invalidate();
      }
      throw e;
    }
  }
  return <details className="pos-admin-surface">
    <summary>Campañas y ofertas privadas</summary>
    <p>El comercio recibe una alerta en su panel de administración. No se envía por correo ni altera ningún cobro.</p>
    <div className="pos-admin-audit-actions">
      <button type="button" disabled={busy||pending!==null} onClick={()=>void run(async()=>{
        invalidate();setSelected([]);setDirectory(await client.campaignDirectory());
      })}>Consultar comercios</button>
      <button type="button" disabled={busy} onClick={()=>void run(async()=>setHistory((await client.campaignHistory()).campaigns))}>Ver publicaciones</button>
    </div>
    <form className="pos-form-grid" onChange={invalidate} onSubmit={e=>{e.preventDefault();review(e.currentTarget);}}>
      <fieldset disabled={busy||pending!==null}>
        <legend>¿Quién recibe la oferta?</legend>
        <label>Alcance<select aria-label="Alcance" value={mode} onChange={e=>{
          const next=e.currentTarget.value;
          if(next==="ONE"||next==="SELECTED"||next==="ALL"){setMode(next);setSelected([]);}
        }}>
          <option value="ONE">Un comercio</option><option value="SELECTED">Varios comercios</option><option value="ALL">Todos los comercios activos</option>
        </select></label>
        {mode!=="ALL" && directory && <div style={{maxHeight:"14rem",overflow:"auto"}}>
          {directory.recipients.map(r=><label key={key(r)}>
            <input type={mode==="ONE"?"radio":"checkbox"} name="recipients" checked={selected.includes(key(r))}
              onChange={e=>{const checked=e.currentTarget.checked;setSelected(list=>mode==="ONE"?[key(r)]:checked?[...list,key(r)]:list.filter(i=>i!==key(r)));}}/>
            {r.companyName} · {r.organizationName}
          </label>)}
        </div>}
        {mode!=="ALL"&&!directory&&<p>Consulta los comercios para elegir destinatarios.</p>}
        {directory?.hasMore&&<p>Directorio limitado. La opción Todos no publica por partes ni deja comercios fuera en silencio.</p>}
        {mode==="ALL"&&<p>Se incluye a cada comercio activo al confirmar. No se enviará a negocios que ingresen después.</p>}
      </fieldset>
      <fieldset disabled={busy||pending!==null}>
        <legend>Condiciones visibles para el comercio</legend>
        <label>Tipo<select name="kind"><option value="EARLY_PAYMENT">Pronto pago</option><option value="SPECIAL_OFFER">Oferta especial</option></select></label>
        <label>Nombre<input name="title" minLength={3} maxLength={100} required/></label>
        <label>Descuento propuesto<select name="percent"><option value="5">5 %</option><option value="10">10 %</option><option value="15">15 %</option></select></label>
        <label>Vence (hora de Colombia)<input name="expires" type="datetime-local" required/></label>
        <label>Condiciones<textarea name="terms" minLength={8} maxLength={1200} required placeholder="Indica qué plan aplica, plazo y exclusiones."/></label>
      </fieldset>
      <button disabled={busy||pending!==null}>Revisar destinatarios y oferta</button>
    </form>
    {preview&&<section className="pos-admin-surface pos-campaign-preview" aria-label="Vista previa de la campaña">
      <h3>{preview.draft.offer.title} · {preview.draft.offer.discountPercent} % propuesto</h3>
      <p>{modeLabel[preview.draft.audience.mode]} · {commerceCount(preview.result.recipients.length)} · Vence el {dates.format(new Date(preview.draft.offer.expiresAt))} (Colombia)</p>
      <p>{preview.draft.offer.terms}</p>
      <ul style={{maxHeight:"12rem",overflow:"auto"}}>{preview.result.recipients.map(r=><li key={key(r)}>{r.companyName} · {r.organizationName}</li>)}</ul>
      <label><input type="checkbox" disabled={busy||pending!==null} checked={confirmed} onChange={e=>setConfirmed(e.currentTarget.checked)}/> Confirmo la oferta y estos destinatarios</label>
      {!pending&&<button type="button" disabled={busy||!confirmed} onClick={()=>void run(()=>publish({
        ...preview.draft,id:uuidV7(),previewDigest:preview.result.digest,confirm:true,
      }))}>Publicar y notificar en el panel</button>}
    </section>}
    {pending&&<button type="button" disabled={busy} onClick={()=>void run(()=>publish(pending))}>Verificar o reintentar la misma publicación</button>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {!!history.length&&<section aria-label="Historial de campañas"><h3>Publicaciones recientes</h3>
      <ul>{history.map(row=><li key={row.id}>
        <strong>{row.title}</strong> · {commerceCount(row.recipientCount)} · {stateLabel[row.status]}
        {client.hasOfferAcceptances&&<button type="button" disabled={busy} onClick={()=>void run(async()=>setResponses(await client.campaignResponses(row.id)))}>Ver aceptaciones de {row.title}</button>}
        {responses?.campaignId===row.id&&<div aria-label="Aceptaciones de esta campaña">
          <p>{responses.acceptedCount} de {responses.recipients.length} comercios aceptaron.</p>
          <ul>{responses.recipients.map((r,i)=><li key={`${r.companyName}/${i}`}>
            {r.companyName} · {r.organizationName} · {r.acceptedAt?`Aceptada el ${dates.format(new Date(r.acceptedAt))} (Colombia)`:"Sin aceptar"}
          </li>)}</ul>
        </div>}
        {row.status==="ACTIVE"&&(revoke===row.id?<button type="button" disabled={busy||pending!==null} onClick={()=>void run(async()=>{
          const value=await client.revokeCampaign(row.id);setHistory(items=>items.map(x=>x.id===value.id?value:x));setRevoke(null);setNotice("Campaña retirada para todos sus destinatarios.");
        })}>Confirmar retiro de la campaña</button>:<button type="button" disabled={busy||pending!==null} onClick={()=>setRevoke(row.id)}>Retirar campaña</button>)}
      </li>)}</ul>
    </section>}
  </details>;
}
