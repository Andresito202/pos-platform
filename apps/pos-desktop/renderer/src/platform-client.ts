import { OfferCampaignResponsesSchema, OfferCampaignDirectorySchema, OfferCampaignPreviewSchema, OfferCampaignReceiptSchema, OfferCampaignHistorySchema,
  type OfferCampaignDraft, type OfferCampaignPublish } from "@pos-platform/contracts";
import { TargetedOfferGlobalListSchema, type TargetedOfferScope, type TargetedOfferPublish } from "@pos-platform/contracts";
import {LicenseAssignmentContextSchema,LicenseAssignmentContextRequestSchema,LicenseAllocationRequestSchema,LicenseActivationPageSchema,LicenseActivationPageRequestSchema,UuidSchema,LicenseOfferDraftSchema,SubscriptionQuoteRequestSchema,SubscriptionPaymentVerifyRequestSchema,SubscriptionBankManualConfirmRequestSchema,type LicenseOfferDraft} from "@pos-platform/contracts";
import {acquireTurnstileToken} from "./turnstile-token.js";
export class PlatformRequestError extends Error { constructor(message:string,readonly status:number){super(message);this.name="PlatformRequestError";} }
export type PublishedOffer=LicenseOfferDraft&{
  version:number;status:"DRAFT"|"ACTIVE";published_at?:string|null;
  features?:ReadonlyArray<{capability_code:string;enabled:boolean;limit_type:string;limit_value:string|null}>;
};
const decode=(value:string)=>Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const encode=(value:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");

/** GLOBAL same-origin HTTPS only. Cookies remain HttpOnly; no bearer/session
 * identifier, password, key or CSRF token is persisted in browser storage. */
export class PlatformClient{
  private csrf:string|null=null;
  private targetedOffersAllowed = false;
  private offerCampaignsAllowed = false;
  private offerAcceptancesAllowed = false;
  private renewalCollectionAllowed=false;
  get hasRenewalCollection(){return this.renewalCollectionAllowed;}
  get hasOfferAcceptances(){return this.offerAcceptancesAllowed;}
  get hasOfferCampaigns(){return this.offerCampaignsAllowed;}
  get hasTargetedOffers(){return this.targetedOffersAllowed;}
  constructor(private readonly location:Pick<Location,"protocol"|"origin">=window.location,private readonly transport:typeof fetch=(input,init)=>fetch(input,init)){
    if(location.protocol!=="https:")throw Error("La administración requiere el origen HTTPS de Central.");
  }
  private async post(path:string,body:unknown,signal?:AbortSignal,csrf=this.csrf):Promise<Record<string,unknown>>{
    const response=await this.transport(this.location.origin+"/v1/platform/"+path,{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
      ...(signal?{signal}:{}),headers:{"content-type":"application/json",...(csrf?{"x-csrf-token":csrf}:{})},body:JSON.stringify(body)});
    if(!response.ok){
      if(response.status===409){
        const problem=await response.json() as {code?:unknown};
        if(problem.code==='LICENSE_OFFER_VERSION_CONFLICT')throw Error("Otro administrador cambió la versión. Recupera el catálogo antes de reintentar.");
        if(problem.code==='SUBSCRIPTION_PAYMENT_NOT_VERIFIED'||problem.code==='SUBSCRIPTION_PAYMENT_NOT_PAID')
          throw Error("El cobro sigue pendiente en el proveedor. No se emite licencia sin pago verificado.");
        if(problem.code==='SUBSCRIPTION_PAYMENT_AMOUNT_MISMATCH')throw Error("El importe observado no coincide con la cotización.");
        if(problem.code==='SUBSCRIPTION_QUOTE_EXPIRED')throw Error("La cotización expiró. Abre una nueva cotización.");
        if(problem.code==='SUBSCRIPTION_QUOTE_CONFLICT')throw Error("La evidencia de pago ya fue usada o entra en conflicto.");
        if(problem.code==='SUBSCRIPTION_BANK_DEPOSIT_DATE_INVALID')throw Error("La fecha de abono no es válida para la cotización.");
        if(problem.code==='SUBSCRIPTION_BANK_MANUAL_ATTESTATION_REQUIRED')
          throw Error("Debes atestiguar la verificación directa en la cuenta bancaria receptora.");
      }
      throw new PlatformRequestError(response.status===429?"Demasiados intentos; espera antes de continuar.":response.status===401||response.status===403?
        "Central rechazó la sesión o los permisos.":response.status===409?"La operación requiere políticas comerciales aprobadas.":"Central no pudo completar la operación.",response.status);
    }
    return await response.json() as Record<string,unknown>;
  }
  private async loginPublicConfig(signal:AbortSignal):Promise<{turnstileSiteKey:string|null}>{
    const response=await this.transport(this.location.origin+"/v1/platform/login/public-config",{
      method:"GET",credentials:"same-origin",cache:"no-store",redirect:"error",...(signal?{signal}:{}),
    });
    if(!response.ok)throw new PlatformRequestError("Central no publicó la configuración de login.",response.status);
    const body=await response.json() as {turnstileSiteKey?:unknown};
    const key=body.turnstileSiteKey;
    if(key===null||key===undefined)return{turnstileSiteKey:null};
    if(typeof key!=="string"||key.length<10||key.length>128)throw Error("Configuración Turnstile inválida.");
    return{turnstileSiteKey:key};
  }
  async login(email:string,password:string,signal:AbortSignal){
    this.csrf=null;
    this.targetedOffersAllowed=false;
    this.offerCampaignsAllowed=false;
    this.offerAcceptancesAllowed=false;
    this.renewalCollectionAllowed=false;
    const {turnstileSiteKey}=await this.loginPublicConfig(signal);
    const turnstileToken=turnstileSiteKey===null?undefined:await acquireTurnstileToken(turnstileSiteKey,signal);
    const start=await this.post("login/begin",{email,password,...(turnstileToken?{turnstileToken}:{})},signal);
    if(typeof start.challenge!=="string"||typeof start.credentialId!=="string"||typeof start.csrfToken!=="string")throw Error("Respuesta de autenticación inválida.");
    const credential=await navigator.credentials.get({publicKey:{challenge:decode(start.challenge),
      rpId:new URL(this.location.origin).hostname,allowCredentials:[{type:"public-key",id:decode(start.credentialId)}],userVerification:"required"},signal});
    if(!(credential instanceof PublicKeyCredential)||!(credential.response instanceof AuthenticatorAssertionResponse))throw Error("Segundo factor no verificado.");
    const assertion=credential.response;
    const result=await this.post("login/complete",{email,password,challenge:start.challenge,response:{id:credential.id,rawId:encode(credential.rawId),
      type:"public-key",clientExtensionResults:credential.getClientExtensionResults(),response:{clientDataJSON:encode(assertion.clientDataJSON),
        authenticatorData:encode(assertion.authenticatorData),signature:encode(assertion.signature),userHandle:assertion.userHandle?encode(assertion.userHandle):null}}},signal,start.csrfToken);
    if(result.authenticated!==true||result.scope!=="GLOBAL"||typeof result.csrfToken!=="string")throw Error("Central no confirmó la sesión GLOBAL.");
    this.csrf=result.csrfToken;
    try{const session=await this.post("session",{},signal);this.targetedOffersAllowed=session.targetedOffers===true;this.offerCampaignsAllowed=session.offerCampaigns===true;this.offerAcceptancesAllowed=session.offerAcceptances===true;this.renewalCollectionAllowed=session.renewalCollection===true;}catch(error){await this.logout().catch(()=>undefined);throw error;}
  }
  async campaignDirectory(){return OfferCampaignDirectorySchema.parse(await this.post("offer-campaigns/directory",{}));}
  async previewCampaign(draft:OfferCampaignDraft){return OfferCampaignPreviewSchema.parse(await this.post("offer-campaigns/preview",draft));}
  async publishCampaign(input:OfferCampaignPublish){return OfferCampaignReceiptSchema.parse(await this.post("offer-campaigns/publish",input));}
  async campaignResponses(id:string){return OfferCampaignResponsesSchema.parse(await this.post("offer-campaigns/responses",{id}));}
  async campaignHistory(){return OfferCampaignHistorySchema.parse(await this.post("offer-campaigns/history",{}));}
  async revokeCampaign(id:string){return OfferCampaignReceiptSchema.parse(await this.post("offer-campaigns/revoke",{id}));}
  async targetedOffers(scope: TargetedOfferScope) {
    return TargetedOfferGlobalListSchema.parse(await this.post("targeted-offers/list",scope));
  }
  async publishTargetedOffer(offer: TargetedOfferPublish) {
    return TargetedOfferGlobalListSchema.parse(await this.post("targeted-offers/publish",offer));
  }
  async revokeTargetedOffer(scope: TargetedOfferScope,id: string) {
    return TargetedOfferGlobalListSchema.parse(await this.post("targeted-offers/revoke",{...scope,id}));
  }
  async initializeTenant(request:{
    tenantName:string;
    companyName:string;
    branchName:string;
    ownerEmail:string;
    ownerFullName:string;
    idempotencyKey:string;
    correlationId:string;
  }){
    const result=await this.post("tenants/initialize",request);

    for(const key of [
      "onboardingId","tenantId","companyId",
      "branchId","ownerUserId","tenantMembershipId"
    ]){
      if(!UuidSchema.safeParse(result[key]).success)
        throw Error("Central no confirmó el registro empresarial.");
    }

    if(result.status!=="READY_FOR_LICENSE")
      throw Error("Estado de registro empresarial inválido.");

    return {
      onboardingId:String(result.onboardingId),
      tenantId:String(result.tenantId),
      companyId:String(result.companyId),
      branchId:String(result.branchId),
      ownerUserId:String(result.ownerUserId),
      tenantMembershipId:String(result.tenantMembershipId),
      status:"READY_FOR_LICENSE" as const
    };
  }
  async offers():Promise<PublishedOffer[]>{
    const result=await this.post("license-offers/catalog",{});
    if(!Array.isArray(result.offers))throw Error("Catálogo de planes inválido.");
    return result.offers.map((raw:unknown)=>{
      if(!raw||typeof raw!=="object"||!("version" in raw)||!Number.isSafeInteger(raw.version)||Number(raw.version)<1||!("status" in raw)||!["DRAFT","ACTIVE"].includes(String(raw.status)))throw Error("Versión de plan inválida.");
      const {version,status,features,published_at,...offer}=raw as Record<string,unknown>;
      if(published_at!==undefined&&published_at!==null&&(typeof published_at!=="string"||!Number.isFinite(Date.parse(published_at))))throw Error("Fecha de publicación inválida.");
      const parsedFeatures=Array.isArray(features)?features.filter((row):row is {capability_code:string;enabled:boolean;limit_type:string;limit_value:string|null}=>{
        return !!row&&typeof row==="object"&&typeof (row as {capability_code?:unknown}).capability_code==="string"
          &&typeof (row as {enabled?:unknown}).enabled==="boolean"
          &&typeof (row as {limit_type?:unknown}).limit_type==="string";
      }).map(row=>({
        capability_code:row.capability_code,enabled:row.enabled,limit_type:row.limit_type,
        limit_value:row.limit_value===undefined||row.limit_value===null?null:String(row.limit_value),
      })):[];
      return {
        ...LicenseOfferDraftSchema.parse(offer),version:Number(version),status:status as "DRAFT"|"ACTIVE",
        features:parsedFeatures,
        ...(published_at!==undefined?{published_at:published_at as string|null}:{}),
      };
    });
  }
  save(offer:LicenseOfferDraft,expectedVersion:number,correlationId:string){return this.post("license-offers/save",{offer,expectedVersion,correlationId});}
  publish(planId:string,expectedVersion:number,correlationId:string){return this.post("license-offers/publish",{planId,expectedVersion,correlationId});}
  async setEntitlements(planId:string,expectedVersion:number,entitlements:readonly string[],correlationId:string){
    const result=await this.post("license-offers/set-entitlements",{planId:UuidSchema.parse(planId),expectedVersion,entitlements,correlationId:UuidSchema.parse(correlationId)});
    if(result.planId!==planId||result.version!==expectedVersion||!Array.isArray(result.entitlements)){
      throw Error("Central no confirmó los módulos del plan.");
    }
    return {planId:String(result.planId),version:Number(result.version),entitlements:result.entitlements.map(String)};
  }
  async createSubscriptionQuote(request:unknown){
    const body=SubscriptionQuoteRequestSchema.parse(request);
    const result=await this.post("subscription-quotes/create",body);
    if(!UuidSchema.safeParse(result.quoteId).success||!UuidSchema.safeParse(result.paymentId).success
      ||!Number.isSafeInteger(result.totalMinor)||Number(result.totalMinor)<=0||result.currencyCode!=="COP"
      ||typeof result.expiresAt!=="string"||!Number.isFinite(Date.parse(result.expiresAt))
      ||typeof result.quoteChecksum!=="string"||!/^[a-f0-9]{64}$/.test(result.quoteChecksum)
      ||typeof result.idempotent!=="boolean"
      ||!["OPENED","NOT_CONFIGURED","PROVIDER_UNAVAILABLE","IDEMPOTENT_EXISTING"].includes(String(result.providerOpenStatus))
      ||(result.paymentStatus!=="PENDING"&&result.paymentStatus!=="CONFIRMED")){
      throw Error("Central no confirmó la cotización. Reintenta con la misma clave de idempotencia.");
    }
    return {
      quoteId:String(result.quoteId),paymentId:String(result.paymentId),totalMinor:Number(result.totalMinor),
      currencyCode:"COP" as const,expiresAt:String(result.expiresAt),quoteChecksum:String(result.quoteChecksum),
      providerReference:typeof result.providerReference==="string"?result.providerReference:null,
      providerOpenStatus:result.providerOpenStatus as "OPENED"|"NOT_CONFIGURED"|"PROVIDER_UNAVAILABLE"|"IDEMPOTENT_EXISTING",
      qr:typeof result.qr==="string"?result.qr:null,
      paymentStatus:(result.paymentStatus==="CONFIRMED"?"CONFIRMED":"PENDING") as "PENDING"|"CONFIRMED",
      idempotent:result.idempotent,
    };
  }
  async recoverSubscriptionCollection(request:unknown){
    const body=SubscriptionPaymentVerifyRequestSchema.parse(request);
    const result=await this.post("subscription-quotes/recover-collection",body);
    if(!UuidSchema.safeParse(result.paymentId).success||!UuidSchema.safeParse(result.quoteId).success
      ||!UuidSchema.safeParse(result.tenantId).success||!UuidSchema.safeParse(result.companyId).success
      ||typeof result.providerReference!=="string"||typeof result.amountScale6!=="string"
      ||!Number.isSafeInteger(result.totalMinor)||Number(result.totalMinor)<=0
      ||result.currencyCode!=="COP"||typeof result.status!=="string"
      ||typeof result.paid!=="boolean"||typeof result.expiresAt!=="string"){
      throw Error("Central no recuperó el recaudo FACTUS. El QR no se muestra.");
    }
    return {
      paymentId:String(result.paymentId),quoteId:String(result.quoteId),
      tenantId:String(result.tenantId),companyId:String(result.companyId),
      providerReference:String(result.providerReference),amountScale6:String(result.amountScale6),
      totalMinor:Number(result.totalMinor),currencyCode:"COP" as const,status:String(result.status),
      qr:typeof result.qr==="string"?result.qr:null,
      paid:result.paid===true,expiresAt:String(result.expiresAt),
    };
  }
  async verifySubscriptionPayment(request:unknown){
    const body=SubscriptionPaymentVerifyRequestSchema.parse(request);
    const result=await this.post("subscription-quotes/verify-payment",body);
    if(!UuidSchema.safeParse(result.paymentId).success||!UuidSchema.safeParse(result.quoteId).success
      ||result.status!=="CONFIRMED"||typeof result.idempotent!=="boolean"
      ||!UuidSchema.safeParse(result.licenseId).success||result.activationStatus!=="NOT_ACTIVATED"
      ||typeof result.licenseIdempotent!=="boolean"||typeof result.contractStatus!=="string"||!result.contractStatus){
      throw Error("Central no verificó el cobro con el proveedor. El pago permanece pendiente.");
    }
    return {
      paymentId:String(result.paymentId),quoteId:String(result.quoteId),status:"CONFIRMED" as const,
      source:typeof result.source==="string"?result.source:null,
      idempotent:result.idempotent,
      reconciliation:result.reconciliation===null||result.reconciliation===undefined?null:String(result.reconciliation),
      licenseId:String(result.licenseId),
      contractStatus:String(result.contractStatus),
      activationStatus:"NOT_ACTIVATED" as const,
      licenseIdempotent:result.licenseIdempotent===true,
    };
  }
  async listPendingSubscriptionPayments(){
    const result=await this.post("subscription-quotes/pending",{});
    if(!Array.isArray(result.payments))throw Error("Central no devolvió cotizaciones pendientes.");
    return result.payments.map((raw:unknown)=>{
      if(!raw||typeof raw!=="object")throw Error("Cotización pendiente inválida.");
      const row=raw as Record<string,unknown>;
      if(!UuidSchema.safeParse(row.quoteId).success||!UuidSchema.safeParse(row.paymentId).success
        ||!Number.isSafeInteger(row.totalMinor)||Number(row.totalMinor)<=0||row.currencyCode!=="COP"
        ||typeof row.expiresAt!=="string"||!Number.isFinite(Date.parse(row.expiresAt))){
        throw Error("Cotización pendiente inválida.");
      }
      return {
        quoteId:String(row.quoteId),paymentId:String(row.paymentId),
        tenantId:String(row.tenantId),companyId:String(row.companyId),
        totalMinor:Number(row.totalMinor),currencyCode:"COP" as const,
        expiresAt:String(row.expiresAt),planId:String(row.planId),planVersion:Number(row.planVersion),
        providerReference:String(row.providerReference),paymentStatus:"PENDING" as const,manualRenewal:row.manualRenewal===true,
      };
    });
  }
  async confirmBankManualSubscriptionPayment(request:unknown){
    const body=SubscriptionBankManualConfirmRequestSchema.parse(request);
    const result=await this.post("subscription-quotes/confirm-bank-manual",body);
    if(!UuidSchema.safeParse(result.paymentId).success||!UuidSchema.safeParse(result.quoteId).success
      ||result.status!=="CONFIRMED"||result.source!=="BANK_MANUAL_VERIFIED"
      ||typeof result.idempotent!=="boolean"||!UuidSchema.safeParse(result.licenseId).success
      ||!(result.activationStatus==="NOT_ACTIVATED"||result.activationStatus==="RENEWAL_READY_TO_DOWNLOAD")||typeof result.licenseIdempotent!=="boolean"
      ||typeof result.contractStatus!=="string"||!result.contractStatus){
      throw Error("Central no confirmó la consignación bancaria. El pago permanece pendiente.");
    }
    return {
      paymentId:String(result.paymentId),quoteId:String(result.quoteId),status:"CONFIRMED" as const,
      source:"BANK_MANUAL_VERIFIED" as const,idempotent:result.idempotent,
      licenseId:String(result.licenseId),contractStatus:String(result.contractStatus),
      activationStatus:result.activationStatus,licenseIdempotent:result.licenseIdempotent===true,
    };
  }
  async assignmentContext(licenseId:string){
    const result=LicenseAssignmentContextSchema.parse(await this.post("licenses/assignment-context",LicenseAssignmentContextRequestSchema.parse({licenseId})));
    if(result.licenseId!==licenseId)throw Error("Central devolvió otra licencia. No se cargaron opciones.");
    return result;
  }
  async issueLicense(paymentId:string,correlationId:string){
    const result=await this.post("licenses/issue",{paymentId:UuidSchema.parse(paymentId),correlationId:UuidSchema.parse(correlationId)});
    if(!UuidSchema.safeParse(result.licenseId).success||typeof result.contractStatus!=="string"||!result.contractStatus||
      result.activationStatus!=="NOT_ACTIVATED"||typeof result.idempotent!=="boolean")throw Error("Central no confirmó la emisión. Reintenta con el mismo pago.");
    return {licenseId:String(result.licenseId),contractStatus:result.contractStatus,idempotent:result.idempotent};
  }
  async allocateLicense(request:unknown){
    const body=LicenseAllocationRequestSchema.parse(request);
    const result=await this.post("licenses/allocate",body);
    if(!UuidSchema.safeParse(result.activationId).success||!["PENDING","ACTIVE","REVOKED"].includes(String(result.status))||
      typeof result.idempotent!=="boolean")throw Error("Central no confirmó la asignación. Conserva la misma solicitud para reintentar.");
    return {activationId:String(result.activationId),status:result.status as "PENDING"|"ACTIVE"|"REVOKED",idempotent:result.idempotent};
  }
  async activations(after:string|null=null){
    return LicenseActivationPageSchema.parse(await this.post("licenses/activations",LicenseActivationPageRequestSchema.parse({after})));
  }
  async revokeActivation(activationId:string,correlationId:string){
    const result=await this.post("licenses/revoke-activation",{activationId:UuidSchema.parse(activationId),correlationId:UuidSchema.parse(correlationId)});
    if(result.status!=="REVOKED"||typeof result.idempotent!=="boolean")throw Error("Central no confirmó la revocación. Actualiza el estado antes de reintentar.");
    return {status:"REVOKED" as const,idempotent:result.idempotent};
  }
  async logout(){try{await this.post("logout",{});}finally{this.csrf=null;}}
}
