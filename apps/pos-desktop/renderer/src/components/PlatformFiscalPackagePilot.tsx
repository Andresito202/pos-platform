import { useRef, useState } from "react";
import type { PlatformClient } from "../platform-client.js";

type Props = { client: Pick<PlatformClient,"lookupFiscalPackage"|"enableFiscalPackage"|"suspendFiscalPackage"> };
type Scope = { tenantId:string;companyId:string;orderId:string };
const stateLabel = {
  AWAITING_PROVIDER:"Pendiente de alta verificada", ENABLED:"Habilitado en Central (piloto)",
  SUSPENDED:"Suspendido", EXPIRED:"Vencido",
};
const colombianDate = new Intl.DateTimeFormat("es-CO", { dateStyle: "long", timeZone: "America/Bogota" });
const inputText=(data:FormData,name:string)=>String(data.get(name)??"").trim();
const timestamp = (text:string) => new Date(text + ":00-05:00").toISOString();

export function PlatformFiscalPackagePilot({client}:Props):React.JSX.Element {
  const [loaded,setLoaded]=useState<{scope:Scope;value:Awaited<ReturnType<Props["client"]["lookupFiscalPackage"]>>}|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const working=useRef(false);
  async function run(action:()=>Promise<void>){
    if(working.current)return;
    working.current=true;setBusy(true);setError(null);
    try{await action();}
    catch{setError("No se confirmó el cambio. Consulta el pedido y revisa el alcance, la vigencia y los permisos antes de reintentar.");}
    finally{setBusy(false);working.current=false;}
  }
  return <details className="pos-admin-surface">
    <summary>Habilitación fiscal por comercio (piloto)</summary>
    <p>Solo recibe pedidos de prueba pagados. El alta se verifica en FACTUS; este panel no emite facturas.</p>
    <form className="pos-form-grid" onSubmit={event=>{
      event.preventDefault();
      const d=new FormData(event.currentTarget);
      const scope={tenantId:inputText(d,"tenant"),companyId:inputText(d,"company"),orderId:inputText(d,"order")};
      setLoaded(null);void run(async()=>setLoaded({scope,value:await client.lookupFiscalPackage(scope)}));
    }} onChange={()=>setLoaded(null)}>
      <label>Referencia de organización<input name="tenant" required disabled={busy}/></label>
      <label>Referencia de comercio<input name="company" required disabled={busy}/></label>
      <label>Pedido comercial<input name="order" required disabled={busy}/></label>
      <button disabled={busy}>Consultar pedido fiscal</button>
    </form>
    {loaded && <section aria-label="Estado fiscal del pedido">
      <p role="status"><strong>{stateLabel[loaded.value.state]}</strong> · {loaded.value.documents} documentos</p>
      <dl className="pos-form-grid" aria-label="Vigencias registradas">
        <div>
          <dt>Certificado de firma digital</dt>
          <dd>{loaded.value.certificateExpiresAt
            ? `${Date.parse(loaded.value.certificateExpiresAt) <= Date.now() ? "Vencido el" : "Vence el"} ${colombianDate.format(new Date(loaded.value.certificateExpiresAt))}`
            : "Pendiente de verificación"}</dd>
        </div>
        <div>
          <dt>Paquete de documentos</dt>
          <dd>{loaded.value.expiresAt
            ? colombianDate.format(new Date(loaded.value.expiresAt))
            : "Pendiente de habilitación"}</dd>
        </div>
      </dl>
      <p>La fecha del certificado proviene de la evidencia registrada en Central. No se emiten ni se cargan certificados aquí.</p>
      {loaded.value.state==="AWAITING_PROVIDER" && <form className="pos-form-grid" onSubmit={event=>{
        event.preventDefault();const d=new FormData(event.currentTarget);
        if(d.get("verified")!=="on")return;
        const {scope,value}=loaded;
        void run(async()=>setLoaded({scope,value:await client.enableFiscalPackage({...scope,expectedVersion:value.version,
          confirmedTaxId:inputText(d,"nit").replace("-", ""),providerReference:inputText(d,"reference"),evidence:"FACTUS_PARTNER_PANEL",
          startsAt:timestamp(inputText(d,"starts")),expiresAt:timestamp(inputText(d,"expires")),
          certificateExpiresAt:timestamp(inputText(d,"cert"))})}));
      }}>
        <label>NIT verificado (igual al registrado en Central)<input name="nit" required maxLength={16} disabled={busy}/></label>
        <label>Referencia del paquete en FACTUS<input name="reference" required maxLength={120} disabled={busy}/></label>
        <label>Inicio del paquete (hora de Colombia)<input name="starts" type="datetime-local" required disabled={busy}/></label>
        <label>Vencimiento del paquete (hora de Colombia)<input name="expires" type="datetime-local" required disabled={busy}/></label>
        <label>Vencimiento del certificado (hora de Colombia)<input name="cert" type="datetime-local" required disabled={busy}/></label>
        <label><input name="verified" type="checkbox" required disabled={busy}/> Verifiqué el alta y el paquete de este NIT en FACTUS</label>
        <button disabled={busy}>Habilitar en Central</button>
      </form>}
      {loaded.value.state==="ENABLED" && <form className="pos-form-grid" onSubmit={event=>{
        event.preventDefault();const d=new FormData(event.currentTarget);
        const {scope,value}=loaded;
        void run(async()=>setLoaded({scope,value:await client.suspendFiscalPackage({...scope,expectedVersion:value.version,reason:inputText(d,"reason")})}));
      }}>
        <label>Motivo de suspensión<select name="reason" disabled={busy}>
          <option value="CUSTOMER_REQUEST">Solicitud del comercio</option><option value="REVIEW_REQUIRED">Requiere revisión</option>
        </select></label>
        <label><input type="checkbox" required disabled={busy}/> Confirmo la suspensión del permiso fiscal en Central</label>
        <button disabled={busy}>Suspender en Central</button>
      </form>}
    </section>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
