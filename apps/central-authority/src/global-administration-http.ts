import { CAMPAIGN_ACTIONS, CAMPAIGN_ROOT, GlobalOfferCampaigns, type CampaignAction } from "./commercial-offer-campaigns.js";
import { TARGETED_OFFER_GLOBAL_ROUTES, TARGETED_OFFER_GLOBAL_PREFIX } from "@pos-platform/contracts";
import { GlobalTargetedOffers, TargetedOfferRejection } from "./targeted-commercial-offers.js";
import { InitializeTenant } from "@pos-platform/application";
import { PostgresOnboardingRepository, type PoolClient } from "@pos-platform/database-postgres";
import { requireLicenseAdministrator } from "./license-administration.js";

import type {IncomingMessage,ServerResponse} from "node:http";
import {TLSSocket} from "node:tls";
import {createHash,randomBytes,timingSafeEqual} from "node:crypto";
import {CanonicalPermission,CentralAdministrationOperation,UuidSchema,uuidV7} from "@pos-platform/contracts";
import type {Pool} from "@pos-platform/database-postgres";
import {GlobalAdministrationSessions,type GlobalAdministrationPolicy} from "./global-administration-sessions.js";
import {LicenseOfferDrafts} from "./license-offer-drafts.js";
import {FixedWindowRateLimiter} from "./fixed-window-rate-limiter.js";
import {SubscriptionLicenseContracts,type FulfillmentPolicyReferences} from "./subscription-license-contracts.js";
import {SubscriptionQuoteContracts} from "./subscription-quote-contracts.js";
import {readCommercialJsonBody,inspectCommercialHeaders,validateCommercialAssertion,sendCommercialJson} from "./commercial-https-request-boundary.js";
import {verifyTurnstileToken} from "./turnstile-siteverify.js";
import type {LicenseCapacityAuthority} from "./license-capacity-authority.js";
import type {SubscriptionCollectionBinding} from "@pos-platform/contracts";
import type {SubscriptionFactusPayGateway} from "./subscription-factus-pay-gateway.js";
import type {SubscriptionLicenseFulfillment} from "./subscription-license-fulfillment.js";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const exact=(o:Record<string,unknown>,keys:string[])=>Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const text=(v:unknown,max:number):v is string=>typeof v==="string"&&v.length>0&&v.length<=max;
const csrfEqual=(a:string,b:string)=>{const left=Buffer.from(a),right=Buffer.from(b);return left.length===right.length&&timingSafeEqual(left,right);};
const FLOW="__Host-camacho_platform_flow";
export interface GlobalAdministrationHttpLimits{
  maximumBodyBytes:number;maximumPendingFlows:number;requestsPerWindow:number;maximumBuckets:number;requestWindowMs:number;
  loginWindowMs:number;maximumLoginPerAddress:number;maximumLoginPerAccount:number;
}

/** The same Central HTTPS listener mounts this closed control-plane handler.
 * GLOBAL cookies cannot authorize BUSINESS, and request IDs never authenticate. */
export function createGlobalAdministrationHandler(input:{pool:Pool;policy:GlobalAdministrationPolicy;limits:GlobalAdministrationHttpLimits;
  fulfillmentPolicies?:readonly FulfillmentPolicyReferences[];subscriptionCollection?:SubscriptionCollectionBinding;
  factusPay?:SubscriptionFactusPayGateway|null;licenseAuthority?:LicenseCapacityAuthority;targetedOffersEnabled?:boolean;offerCampaignsEnabled?:boolean;offerAcceptancesEnabled?:boolean;renewalCollectionEnabled?:boolean;
  subscriptionFulfillment?:SubscriptionLicenseFulfillment|null;turnstileSecret?:string|null;turnstileSiteKey?:string|null}){
  const {policy,limits}=input;
  if(!Object.values(limits).every(n=>Number.isSafeInteger(n)&&n>0))throw Error("GLOBAL_HTTP_EXPLICIT_LIMITS_REQUIRED");
  const turnstileSecret=input.turnstileSecret??null;
  const turnstileSiteKey=input.turnstileSiteKey??null;
  if((turnstileSecret===null)!==(turnstileSiteKey===null))throw Error("GLOBAL_TURNSTILE_PAIR_REQUIRED");
  const sessions=new GlobalAdministrationSessions(input.pool,policy),offers=new LicenseOfferDrafts(input.pool,policy.maximumReauthenticationAgeMs,
    {origin:policy.origin,lockTimeoutMs:policy.lockTimeoutMs,statementTimeoutMs:policy.statementTimeoutMs});
  const limiter=new FixedWindowRateLimiter(limits.requestsPerWindow,limits.maximumBuckets,limits.requestWindowMs);
  const licenseLimits={reauthenticationMs:policy.maximumReauthenticationAgeMs,
    lockTimeoutMs:policy.lockTimeoutMs,statementTimeoutMs:policy.statementTimeoutMs};
  // HTTP GLOBAL path stays session-bound; autonomous SERVICE issue is the fulfillment worker.
  const licenses=new SubscriptionLicenseContracts(input.pool,input.fulfillmentPolicies??null,licenseLimits,null);
  const quotes=new SubscriptionQuoteContracts(input.pool,input.fulfillmentPolicies??null,input.subscriptionCollection??null,licenseLimits,input.factusPay??null,input.renewalCollectionEnabled===true);
  const fulfillment=input.subscriptionFulfillment??null;
  const targetedOffers=input.targetedOffersEnabled?new GlobalTargetedOffers(input.pool,policy):null;
  const campaigns=input.offerCampaignsEnabled?new GlobalOfferCampaigns(input.pool,policy,input.offerAcceptancesEnabled===true):null;
  const pending=new Map<string,{email:string;challenge:string;csrf:string;expiresAt:number}>();
  let starting=0;
  const flowCookie=(value:string,age:number)=>`${FLOW}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;
  return async(req:IncomingMessage,res:ServerResponse)=>{
    try{
      if(!(req.socket instanceof TLSSocket)||!req.socket.encrypted||req.headers.host!==new URL(policy.origin).host){
        sendCommercialJson(res,403,{code:"GLOBAL_REQUEST_REJECTED"});return;}
      const path=req.url;
      if(req.method==="GET"&&path==="/v1/platform/login/public-config"){
        if(req.headers["sec-fetch-site"]!=="same-origin"){sendCommercialJson(res,403,{code:"GLOBAL_REQUEST_REJECTED"});return;}
        inspectCommercialHeaders(req);
        sendCommercialJson(res,200,{turnstileSiteKey});return;
      }
      if(req.method!=="POST"||req.headers.origin!==policy.origin||req.headers["sec-fetch-site"]!=="same-origin"){
        sendCommercialJson(res,403,{code:"GLOBAL_REQUEST_REJECTED"});return;}
      inspectCommercialHeaders(req);
      if(!limiter.allow(req.socket.remoteAddress??"unknown")){sendCommercialJson(res,429,{code:"GLOBAL_RATE_LIMITED"});return;}
      for(const [key,value] of pending)if(value.expiresAt<=Date.now())pending.delete(key);
      const {object:b}=await readCommercialJsonBody(req,limits.maximumBodyBytes);
      if(path==="/v1/platform/login/begin"||path==="/v1/platform/login/complete"){
        const begin=path.endsWith("/begin");
        const beginKeys=exact(b,["email","password"])||exact(b,["email","password","factorId"])
          ||exact(b,["email","password","turnstileToken"])||exact(b,["email","password","factorId","turnstileToken"]);
        if(!(begin?beginKeys:exact(b,["email","password","challenge","response"]))||!text(b.email,320)||!text(b.password,1024)||
          (begin?b.factorId!==undefined&&!UuidSchema.safeParse(b.factorId).success:!text(b.challenge,128)||!validateCommercialAssertion(b.response))){sendCommercialJson(res,400,{code:"GLOBAL_REQUEST_REJECTED"});return;}
        if(!await sessions.spendLoginBudget(req.socket.remoteAddress??"unknown",b.email,{windowMs:limits.loginWindowMs,
          maximumPerAddress:limits.maximumLoginPerAddress,maximumPerAccount:limits.maximumLoginPerAccount})){
          sendCommercialJson(res,429,{code:"GLOBAL_RATE_LIMITED"});return;}
        if(begin){
          if(turnstileSecret!==null){
            const token=typeof b.turnstileToken==="string"?b.turnstileToken:"";
            const remote=req.socket.remoteAddress;
            if(!await verifyTurnstileToken({secret:turnstileSecret,token,...(remote?{remoteip:remote}:{})})){
              sendCommercialJson(res,401,{code:"GLOBAL_TURNSTILE_REJECTED"});return;}
          }
          if(pending.size+starting>=limits.maximumPendingFlows){sendCommercialJson(res,429,{code:"GLOBAL_RATE_LIMITED"});return;}
          starting++;
          let challenge;try{challenge=await sessions.begin({email:b.email,password:b.password,...(b.factorId===undefined?{}:{factorId:String(b.factorId)}),correlationId:uuidV7()});}
          finally{starting--;}
          if(!challenge){sendCommercialJson(res,401,{code:"GLOBAL_AUTHENTICATION_REJECTED"});return;}
          const flow=randomBytes(32).toString("base64url"),csrf=randomBytes(32).toString("base64url");
          pending.set(hash(flow),{email:b.email.trim().toLowerCase(),challenge:challenge.challenge,csrf:hash(csrf),expiresAt:Date.now()+policy.challengeLifetimeMs});
          sendCommercialJson(res,200,{...challenge,csrfToken:csrf},flowCookie(flow,Math.floor(policy.challengeLifetimeMs/1000)));return;
        }
        const values=(req.headers.cookie??"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(FLOW+"="));
        const token=values.length===1?values[0]!.slice(FLOW.length+1):"",key=hash(token),flow=pending.get(key);pending.delete(key);
        const csrf=req.headers["x-csrf-token"];
        if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!flow||flow.expiresAt<=Date.now()||flow.email!==b.email.trim().toLowerCase()||flow.challenge!==b.challenge||
          typeof csrf!=="string"||!csrfEqual(hash(csrf),flow.csrf)){sendCommercialJson(res,401,{code:"GLOBAL_AUTHENTICATION_REJECTED"},flowCookie("",0));return;}
        const result=await sessions.complete({email:b.email,password:b.password,challenge:String(b.challenge),response:b.response as Parameters<GlobalAdministrationSessions["complete"]>[0]["response"]},req.headers.cookie??null);
        if(!result){sendCommercialJson(res,401,{code:"GLOBAL_AUTHENTICATION_REJECTED"},flowCookie("",0));return;}
        res.setHeader("set-cookie",[result.setCookie,flowCookie("",0)]);
        sendCommercialJson(res,200,{authenticated:true,scope:"GLOBAL",csrfToken:result.csrfToken});return;
      }
      const request={method:"POST",origin:policy.origin,fetchSite:"same-origin",cookie:req.headers.cookie??null,
        csrfToken:typeof req.headers["x-csrf-token"]==="string"?req.headers["x-csrf-token"]:null};
      if(path==="/v1/platform/logout"){
        if(!exact(b,[])){sendCommercialJson(res,400,{code:"GLOBAL_REQUEST_REJECTED"});return;}
        const closed=await sessions.close(request);sendCommercialJson(res,closed?200:401,{closed:closed!==null},sessions.clearCookie());return;
      }
      if(path==="/v1/platform/tenants/initialize"){
        const sessionId=await sessions.authorize(
          request,CentralAdministrationOperation.TENANT_INITIALIZE
        );

        if(!sessionId){
          sendCommercialJson(res,403,{code:"TENANT_AUTHORIZATION_REJECTED"});
          return;
        }

        const keys=[
          "tenantName","companyName","branchName",
          "ownerEmail","ownerFullName","idempotencyKey","correlationId"
        ];

        if(!exact(b,keys) ||
          !keys.every(k=>text(b[k],320)) ||
          !UuidSchema.safeParse(b.correlationId).success ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.ownerEmail))){
          sendCommercialJson(res,400,{code:"TENANT_REQUEST_INVALID"});
          return;
        }

        const actor=await input.pool.query(
          "SELECT user_id FROM identity.sessions WHERE id=$1 AND revoked_at IS NULL",
          [sessionId]
        );

        const actorId=actor.rows[0]?.user_id;

        if(!UuidSchema.safeParse(actorId).success){
          sendCommercialJson(res,403,{code:"TENANT_AUTHORIZATION_REJECTED"});
          return;
        }

        const repository=new PostgresOnboardingRepository(
          input.pool,
          async native=>{
            const c=native as PoolClient;

            await c.query(
              "SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)",
              [`${policy.lockTimeoutMs}ms`,`${policy.statementTimeoutMs}ms`]
            );

            const authorized=await requireLicenseAdministrator(
              c,sessionId,policy.maximumReauthenticationAgeMs,
              CentralAdministrationOperation.TENANT_INITIALIZE
            );

            if(authorized.user_id!==actorId)
              throw Error("TENANT_ACTOR_MISMATCH");
          }
        );

        const onboarding=new InitializeTenant(repository,{
          authorize:async requested=>{
            if(requested.type!=="PLATFORM_ACCOUNT" ||
               requested.id!==actorId)
              throw Error("TENANT_ACTOR_REJECTED");
          }
        });

        const result=await onboarding.execute({
          actor:{type:"PLATFORM_ACCOUNT",id:actorId},
          tenantName:String(b.tenantName),
          companyName:String(b.companyName),
          branchName:String(b.branchName),
          ownerEmail:String(b.ownerEmail),
          ownerFullName:String(b.ownerFullName),
          initialLocale:"es-CO",
          initialTimezone:"America/Bogota",
          initialCurrency:"COP",
          initialConfiguration:{},
          idempotencyKey:String(b.idempotencyKey),
          correlationId:String(b.correlationId)
        });

        sendCommercialJson(res,200,result);
        return;
      }
      if (targetedOffers && path && TARGETED_OFFER_GLOBAL_ROUTES.includes(path)) {
        const actor = await sessions.authorize(request, CentralAdministrationOperation.TENANT_INITIALIZE);
        if (!actor) { sendCommercialJson(res,403,{code:"TARGETED_OFFER_AUTHORITY_REQUIRED"}); return; }
        try {
          const result = await targetedOffers.execute(actor,path.slice(TARGETED_OFFER_GLOBAL_PREFIX.length),b);
          sendCommercialJson(res,200,result);
        } catch (error) {
          if (!(error instanceof TargetedOfferRejection)) throw error;
          sendCommercialJson(res,error.status,{code:error.code});
        }
        return;
      }
      if (campaigns && path?.startsWith(CAMPAIGN_ROOT)) {
        const action=path.slice(CAMPAIGN_ROOT.length) as CampaignAction;
        if(!CAMPAIGN_ACTIONS.includes(action)){sendCommercialJson(res,404,{code:"GLOBAL_NOT_FOUND"});return;}
        const actor=await sessions.authorize(request,CentralAdministrationOperation.TENANT_INITIALIZE);
        if(!actor){sendCommercialJson(res,403,{code:"CAMPAIGN_AUTHORITY_REQUIRED"});return;}
        try{sendCommercialJson(res,200,await campaigns.execute(actor,action,b));}
        catch(error){
          if(!(error instanceof TargetedOfferRejection))throw error;
          sendCommercialJson(res,error.status,{code:error.code});
        }
        return;
      }
      const allowed=["/v1/platform/session","/v1/platform/license-offers/list","/v1/platform/license-offers/catalog","/v1/platform/license-offers/save","/v1/platform/license-offers/set-entitlements","/v1/platform/license-offers/publish","/v1/platform/subscription-quotes/create","/v1/platform/subscription-quotes/pending","/v1/platform/subscription-quotes/recover-collection","/v1/platform/subscription-quotes/verify-payment","/v1/platform/subscription-quotes/confirm-bank-manual","/v1/platform/subscription-quotes/fulfillment-status","/v1/platform/licenses/issue","/v1/platform/licenses/allocate","/v1/platform/licenses/revoke-activation","/v1/platform/licenses/activations","/v1/platform/licenses/assignment-context"];
      if(!allowed.includes(path??"")){sendCommercialJson(res,404,{code:"GLOBAL_NOT_FOUND"});return;}
      const session=await sessions.authorize(request,(path==="/v1/platform/licenses/revoke-activation"||path==="/v1/platform/licenses/activations")?CentralAdministrationOperation.LICENSE_REVOKE:
        path?.startsWith("/v1/platform/licenses/")||path?.startsWith("/v1/platform/subscription-quotes/")?CentralAdministrationOperation.LICENSE_ISSUE:CanonicalPermission.LICENSE_PLAN_MANAGE);
      if(!session){sendCommercialJson(res,401,{code:"GLOBAL_AUTHORIZATION_REJECTED"});return;}
      if(path==="/v1/platform/session"&&exact(b,[])){const publishTargetedOffers = (targetedOffers || campaigns) && await sessions.authorize(request, CentralAdministrationOperation.TENANT_INITIALIZE);
        sendCommercialJson(res,200,{authenticated:true,scope:"GLOBAL",permissions:[CanonicalPermission.LICENSE_PLAN_MANAGE],
          ...(publishTargetedOffers && targetedOffers ? {targetedOffers:true} : {}),
          ...(publishTargetedOffers && campaigns ? {offerCampaigns:true} : {}),
          ...(publishTargetedOffers && campaigns && input.offerAcceptancesEnabled ? {offerAcceptances:true} : {}),
          ...(input.renewalCollectionEnabled ? {renewalCollection:true} : {})});return;}
      if(path==="/v1/platform/license-offers/list"&&exact(b,[])){sendCommercialJson(res,200,{offers:await offers.published()});return;}
      if(path==="/v1/platform/license-offers/catalog"&&exact(b,[])){sendCommercialJson(res,200,{offers:await offers.administrativeCatalog(session)});return;}
      if(path==="/v1/platform/license-offers/save"&&exact(b,["offer","expectedVersion","correlationId"])){
        sendCommercialJson(res,200,await offers.save(session,b.offer,Number(b.expectedVersion),String(b.correlationId)));return;}
      if(path==="/v1/platform/license-offers/set-entitlements"&&exact(b,["planId","expectedVersion","entitlements","correlationId"])){
        sendCommercialJson(res,200,await offers.setEntitlements(session,String(b.planId),Number(b.expectedVersion),b.entitlements,String(b.correlationId)));return;}
      if(path==="/v1/platform/license-offers/publish"&&exact(b,["planId","expectedVersion","correlationId"])){
        sendCommercialJson(res,200,await offers.publish(session,String(b.planId),Number(b.expectedVersion),String(b.correlationId)));return;}
      if(path==="/v1/platform/subscription-quotes/create"){
        sendCommercialJson(res,200,await quotes.create(session,b));return;
      }
      if(path==="/v1/platform/subscription-quotes/pending"&&exact(b,[])){
        sendCommercialJson(res,200,await quotes.listPending(session));return;
      }
      if(path==="/v1/platform/subscription-quotes/recover-collection"){
        sendCommercialJson(res,200,await quotes.recoverCollection(session,b));return;
      }
      if(path==="/v1/platform/subscription-quotes/fulfillment-status"&&exact(b,[])){
        if(!fulfillment){sendCommercialJson(res,409,{code:"SUBSCRIPTION_FULFILLMENT_NOT_PROVISIONED"});return;}
        sendCommercialJson(res,200,{jobs:await fulfillment.queue.listRecent(100)});return;
      }
      if(path==="/v1/platform/subscription-quotes/verify-payment"){
        const verified=await quotes.verifyPayment(session,b);
        const correlationId=typeof b.correlation_id==="string"?b.correlation_id:uuidV7();
        if(fulfillment&&verified.source){
          await fulfillment.enqueueConfirmedPayment({
            paymentId:verified.paymentId,
            source:verified.source,
            correlationId,
          });
        }
        try{
          const issued=await licenses.issue(session,verified.paymentId,correlationId);
          if(fulfillment)await fulfillment.recordIssued(verified.paymentId,issued.licenseId);
          sendCommercialJson(res,200,{
            ...verified,
            licenseId:issued.licenseId,
            contractStatus:issued.contractStatus,
            activationStatus:issued.activationStatus,
            licenseIdempotent:issued.idempotent,
            issueActor:issued.actorKind,
          });
        }catch(error){
          // Payment is CONFIRMED and queued; try SERVICE recovery before failing the HTTP call.
          if(fulfillment){
            const recovery=await fulfillment.tryIssueAsService(verified.paymentId,correlationId);
            if(recovery.issued){
              sendCommercialJson(res,200,{
                ...verified,
                licenseId:recovery.issued.licenseId,
                contractStatus:recovery.issued.contractStatus,
                activationStatus:recovery.issued.activationStatus,
                licenseIdempotent:recovery.issued.idempotent,
                issueActor:recovery.issued.actorKind,
              });
              return;
            }
          }
          throw error;
        }
        return;
      }
      if(path==="/v1/platform/subscription-quotes/confirm-bank-manual"){
        const confirmed=await quotes.confirmBankManual(session,b);
        if(confirmed.renewedLicenseId){
          sendCommercialJson(res,200,{...confirmed,licenseId:confirmed.renewedLicenseId,contractStatus:"ACTIVE",
            activationStatus:"RENEWAL_READY_TO_DOWNLOAD",licenseIdempotent:confirmed.idempotent});return;
        }
        const correlationId=typeof b.correlation_id==="string"?b.correlation_id:uuidV7();
        if(fulfillment){
          await fulfillment.enqueueConfirmedPayment({
            paymentId:confirmed.paymentId,
            source:confirmed.source,
            correlationId,
          });
        }
        try{
          const issued=await licenses.issue(session,confirmed.paymentId,correlationId);
          if(fulfillment)await fulfillment.recordIssued(confirmed.paymentId,issued.licenseId);
          sendCommercialJson(res,200,{
            ...confirmed,
            licenseId:issued.licenseId,
            contractStatus:issued.contractStatus,
            activationStatus:issued.activationStatus,
            licenseIdempotent:issued.idempotent,
            issueActor:issued.actorKind,
          });
        }catch(error){
          if(fulfillment){
            const recovery=await fulfillment.tryIssueAsService(confirmed.paymentId,correlationId);
            if(recovery.issued){
              sendCommercialJson(res,200,{
                ...confirmed,
                licenseId:recovery.issued.licenseId,
                contractStatus:recovery.issued.contractStatus,
                activationStatus:recovery.issued.activationStatus,
                licenseIdempotent:recovery.issued.idempotent,
                issueActor:recovery.issued.actorKind,
              });
              return;
            }
          }
          throw error;
        }
        return;
      }
      if(path==="/v1/platform/licenses/assignment-context"){
        if(!input.licenseAuthority){sendCommercialJson(res,409,{code:"LICENSE_ACTIVATION_NOT_PROVISIONED"});return;}
        sendCommercialJson(res,200,await input.licenseAuthority.assignmentContext(session,b));return;
      }
      if(path==="/v1/platform/licenses/activations"){
        if(!input.licenseAuthority){sendCommercialJson(res,409,{code:"LICENSE_ACTIVATION_NOT_PROVISIONED"});return;}
        sendCommercialJson(res,200,await input.licenseAuthority.listActivations(session,b));return;
      }
      if(path==="/v1/platform/licenses/allocate"){
        if(!input.licenseAuthority){sendCommercialJson(res,409,{code:"LICENSE_ACTIVATION_NOT_PROVISIONED"});return;}
        sendCommercialJson(res,200,await input.licenseAuthority.allocate(session,b));return;
      }
      if(path==="/v1/platform/licenses/revoke-activation"&&exact(b,["activationId","correlationId"])){
        if(!input.licenseAuthority){sendCommercialJson(res,409,{code:"LICENSE_ACTIVATION_NOT_PROVISIONED"});return;}
        sendCommercialJson(res,200,await input.licenseAuthority.revoke(session,String(b.activationId),String(b.correlationId)));return;
      }
      if(path==="/v1/platform/licenses/issue"&&exact(b,["paymentId","correlationId"])){
        sendCommercialJson(res,200,await licenses.issue(session,String(b.paymentId),String(b.correlationId)));return;}
      sendCommercialJson(res,400,{code:"GLOBAL_REQUEST_REJECTED"});
    }catch(e){
      if(e instanceof Error&&/LICENSE_OFFER_(VERSION_CONFLICT|STALE_PUBLICATION_REJECTED|IDEMPOTENCY_CONFLICT)/.test(e.message)){
        sendCommercialJson(res,409,{code:"LICENSE_OFFER_VERSION_CONFLICT"});return;
      }
      if(e instanceof Error&&/SUBSCRIPTION_QUOTE_IDEMPOTENCY_CONFLICT|SUBSCRIPTION_PAYMENT_EVIDENCE_CONFLICT|SUBSCRIPTION_PAYMENT_EVIDENCE_REUSED/.test(e.message)){
        sendCommercialJson(res,409,{code:"SUBSCRIPTION_QUOTE_CONFLICT"});return;
      }
      if(e instanceof Error&&/SUBSCRIPTION_PAYMENT_NOT_VERIFIED|SUBSCRIPTION_PAYMENT_NOT_PAID|SUBSCRIPTION_PAYMENT_AMOUNT_MISMATCH|SUBSCRIPTION_QUOTE_EXPIRED|SUBSCRIPTION_BANK_DEPOSIT_DATE_INVALID|SUBSCRIPTION_BANK_MANUAL_ATTESTATION_REQUIRED/.test(e.message)){
        sendCommercialJson(res,409,{code:e.message});return;
      }
      const status=e instanceof Error&&"status" in e&&[400,413,415].includes(Number(e.status))?Number(e.status):
        e instanceof Error&&["SUBSCRIPTION_FISCAL_SUPPORT_POLICY_REQUIRED","LICENSING_FULFILLMENT_POLICY_REQUIRED","SUBSCRIPTION_COLLECTION_NOT_PROVISIONED"].includes(e.message)?409:400;
      sendCommercialJson(res,status,{code:status===409?(e instanceof Error&&e.message==="SUBSCRIPTION_COLLECTION_NOT_PROVISIONED"?"SUBSCRIPTION_COLLECTION_NOT_PROVISIONED":"FISCAL_SUPPORT_POLICY_REQUIRED"):"GLOBAL_REQUEST_REJECTED"});
    }
  };
}
