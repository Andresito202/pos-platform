import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { SubscriptionQuoteContracts } from "../src/subscription-quote-contracts.js";
import { LicenseCapacityAuthority, LICENSE_ACTIVATION_PATH } from "../src/license-capacity-authority.js";
import { createDeviceRequestAuthorization } from "@pos-platform/device-trust";
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { createServer, request } from "node:https";
import { describe, expect, it } from "vitest";
import { BusinessAdministrationProvisionSchema, addLicenseCalendarMonths, canonicalSessionTrustJson, uuidV7 } from "@pos-platform/contracts";
import { createPostgresPool } from "@pos-platform/database-postgres";
import { createBusinessAdministrationHandler } from "../src/business-administration-http.js";
import { createGlobalAdministrationHandler } from "../src/global-administration-http.js";
import { createPlatformPasswordVerifier } from "../src/platform-password-verifier.js";
import { businessTestTls } from "./helpers/business-test-tls.js";

const dbName = /^\/pos_subscription_quotes_test_[a-f0-9]{16}$/;
const adminUrl = process.env.TARGETED_MFA_TEST_ADMIN_URL;
const runtimeUrl = process.env.TARGETED_MFA_TEST_RUNTIME_URL;
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest();
const globals = "/v1/platform/";
const businesses = "/v1/business/";
const rpId = "localhost";

describe.skipIf(!adminUrl || !runtimeUrl)("targeted offers with real HTTPS and WebAuthn MFA", () => {
  it("logs in GLOBAL and BUSINESS, delivers an offer to its company, preserves withdrawal", async () => {
    // Seeded test accounts and credentials only. Never use a deployed database.
    for (const value of [adminUrl!,runtimeUrl!]) {
      const u = new URL(value);
      expect(u.hostname).toBe("127.0.0.1");
      expect(u.port).toBe("55433");
      expect(u.pathname).toMatch(dbName);
    }
    const admin = createPostgresPool(adminUrl!,2), runtime = createPostgresPool(runtimeUrl!,4);
    const tls = businessTestTls(rpId);
    const server = createServer(tls);
    try {
      const tenant=uuidV7(), secondTenant=uuidV7(), company=uuidV7(), otherCompany=uuidV7(), acrossCompany=uuidV7();
      await admin.query(`INSERT INTO tenancy.tenants(id,name,status,created_at,updated_at)
        VALUES($1,'Organización de prueba A','ACTIVE',now(),now()),($2,'Organización de prueba B','ACTIVE',now(),now())`,[tenant,secondTenant]);
      for(const [id,scopeId,name] of [[company,tenant,"Comercio de prueba A"],[otherCompany,tenant,"Comercio de prueba B"],[acrossCompany,secondTenant,"Comercio de prueba C"]]){
        await admin.query(`INSERT INTO organization.companies(id,tenant_id,trade_name,timezone,currency_code,status,created_at,updated_at)
          VALUES($1,$2,$3,'America/Bogota','COP','ACTIVE',now(),now())`,[id,scopeId,name]);
      }

      async function provision(companyId:string|null,memberTenant=tenant) {
        const user=uuidV7(), membership=uuidV7(), factor=uuidV7(),material=uuidV7();
        const email=`${uuidV7()}@example.invalid`, password=randomBytes(24).toString("hex");
        const credentialId=randomBytes(32).toString("base64url");
        const pair=generateKeyPairSync("ec",{namedCurve:"prime256v1"}), jwk=pair.publicKey.export({format:"jwk"});
        const cose=Buffer.concat([Buffer.from("a5010203262001215820","hex"),Buffer.from(jwk.x!,"base64url"),
          Buffer.from("225820","hex"),Buffer.from(jwk.y!,"base64url")]);
        await admin.query(`INSERT INTO identity.users(id,email,email_normalized,full_name,status,created_at,updated_at)
          VALUES($1,$2,$2,'Solo pruebas','ACTIVE',now(),now())`,[user,email]);
        await admin.query(`INSERT INTO identity.user_credentials(id,user_id,credential_type,verifier,status,created_at)
          VALUES($1,$2,'PASSWORD',$3,'ACTIVE',now())`,[uuidV7(),user,await createPlatformPasswordVerifier(password,"owasp-19m-t2-p1")]);
        await admin.query(`INSERT INTO identity.mfa_factors(id,user_id,factor_type,secret_reference,status,enrolled_at,verified_at)
          VALUES($1,$2,'WEBAUTHN',$3,'ACTIVE',now(),now())`,[factor,user,"webauthn:v1:"+material]);
        await admin.query(`INSERT INTO identity.webauthn_credential_material(id,factor_id,credential_id,public_key_cose_base64url)
          VALUES($1,$2,$3,$4)`,[material,factor,credentialId,cose.toString("base64url")]);
        if(companyId===null){
          const ctx=await admin.connect();
          try {
            await ctx.query("BEGIN");
            await ctx.query("SELECT set_config('app.audit_id',$1,true),set_config('app.correlation_id',$2,true)",[uuidV7(),uuidV7()]);
            const grant=await ctx.query(`INSERT INTO "authorization".platform_role_assignments
              (id,user_id,role_id,status,valid_from,created_at,created_by_actor_type)
              SELECT $1,$2,id,'ACTIVE',now(),now(),'SYSTEM' FROM "authorization".roles
              WHERE code='PLATFORM_OWNER' AND scope_type='PLATFORM' AND status='ACTIVE'`,[uuidV7(),user]);
            expect(grant.rowCount).toBe(1);
            await ctx.query("COMMIT");
          } catch (error) {await ctx.query("ROLLBACK");throw error;} finally {ctx.release();}
        } else {
          await admin.query(`INSERT INTO tenancy.tenant_memberships
            (id,tenant_id,user_id,membership_type,status,created_by_actor_type,created_at,activated_at)
            VALUES($1,$2,$3,'ADMIN','ACTIVE','SYSTEM',now(),now())`,[membership,memberTenant,user]);
          const grant=await admin.query(`INSERT INTO "authorization".user_role_assignments
            (id,tenant_id,tenant_membership_id,role_id,company_id,status,valid_from,created_at,created_by_actor_type)
            SELECT $1,$2,$3,id,$4,'ACTIVE',now(),now(),'SYSTEM' FROM "authorization".roles
            WHERE code='GENERAL_ADMIN' AND scope_type='BUSINESS' AND status='ACTIVE'`,[uuidV7(),memberTenant,membership,companyId]);
          expect(grant.rowCount).toBe(1);
        }
        return { email,password,membership,memberTenant,credentialId,key:pair.privateKey };
      }
      const platform = await provision(null), buyer = await provision(company), otherBuyer = await provision(otherCompany), acrossBuyer = await provision(acrossCompany,secondTenant);

      await new Promise<void>((resolve)=>server.listen(0,"127.0.0.1",resolve));
      const address=server.address();
      if(!address || typeof address==="string")throw Error("Test listener unavailable");
      const port=address.port,origin=`https://${rpId}:${port}`;
      const rejection=await createPlatformPasswordVerifier(randomBytes(24).toString("hex"),"owasp-19m-t2-p1");
      const limits={maximumBodyBytes:16384,maximumPendingFlows:10,requestsPerWindow:100,maximumBuckets:10,requestWindowMs:60000,
        loginWindowMs:60000,maximumLoginPerAddress:50,maximumLoginPerAccount:10};
      const platformHttp=createGlobalAdministrationHandler({pool:runtime,targetedOffersEnabled:true,offerCampaignsEnabled:true,offerAcceptancesEnabled:true,limits,policy:{
        mode:"ISOLATED_VALIDATION",origin,rpId,policyReference:"TEST_ONLY",rejectionVerifier:rejection,challengeLifetimeMs:60000,
        sessionLifetimeMs:300000,maximumMfaAgeMs:60000,maximumReauthenticationAgeMs:300000,browserLifetimeMs:300000,
        idleTimeoutMs:300000,lockTimeoutMs:2000,statementTimeoutMs:10000,
      }});
      const businessPolicy=BusinessAdministrationProvisionSchema.parse({
        profile:"CAMACHO_BUSINESS_ADMINISTRATION_V1",origin,rp_id:rpId,expected_database:"camacho_pos",
        rejection_verifier_file:"UNUSED_TEST_ONLY",
        migration_checksums:Object.fromEntries(["013_business_browser_sessions","015_authorization_snapshot_sequences",
          "019_subscription_quotes","020_subscription_payments","022_license_activations","023_license_offer_terms",
          "029_cash_register_master","030_commercial_authorization_catalog","031_business_owner_role",
          "032_tenant_initialization_permission","033_cash_register_license_bindings"].map(id=>[id,"a".repeat(64)])),
        license_policy:{profile:"CAMACHO_LICENSE_ACTIVATION_V1",policy_reference:"TEST_ONLY",subscription_grace_days:3,
          grace_basis:"ELAPSED_24_HOURS",perpetual_use:"NO_EXPIRY",support_and_external_services:"SEPARATE",
          accepted_contract_policy_references:["TEST_ONLY"],offline_capabilities:["CASH_REGISTER"]},
        renderer:{directory:"UNUSED_TEST_ONLY",maximum_asset_bytes:10000},
        limits:{challenge_ms:60000,session_ms:300000,browser_ms:300000,mfa_age_ms:60000,reauthentication_ms:300000,idle_ms:300000,
          sql_lock_ms:2000,sql_statement_ms:10000,maximum_body_bytes:16384,maximum_pending_flows:10,
          requests_per_window:100,maximum_buckets:100,request_window_ms:60000,maximum_login_per_account:10,login_window_ms:60000,maximum_login_per_address:50},
      });
      const businessHttp=createBusinessAdministrationHandler(runtime,businessPolicy,rejection,null,null,false,true,true,true,true,true);
      server.on("request",(req,res)=>{void (req.url?.startsWith(globals)?platformHttp:businessHttp)(req,res);});

      function post(route:string,body:unknown={},auth:Record<string,string>={}){
        const payload=JSON.stringify(body);
        return new Promise<{status:number;body:Record<string,unknown>;cookies:string[]}>((resolve,reject)=>{
          const req=request({hostname:"127.0.0.1",servername:rpId,port,path:route,method:"POST",ca:tls.cert,headers:{
            host:`${rpId}:${port}`,origin,"sec-fetch-site":"same-origin","content-type":"application/json","content-length":Buffer.byteLength(payload),...auth,
          }},res=>{
            let data="";res.on("data",chunk=>{data+=chunk.toString();});
            res.on("end",()=>{ try {resolve({status:res.statusCode!,body:JSON.parse(data),cookies:res.headers["set-cookie"]??[]});} catch(error){reject(error);} });
          });req.on("error",reject);req.end(payload);
        });
      }
      async function login(prefix:string, account:typeof platform) {
        const begin=await post(prefix+"login/begin",{email:account.email,password:account.password});
        expect(begin.status).toBe(200);
        expect(begin.body.credentialId).toBe(account.credentialId);
        const challenge=String(begin.body.challenge);
        const clientData=Buffer.from(JSON.stringify({type:"webauthn.get",challenge,origin,crossOrigin:false}));
        const authData=Buffer.alloc(37);
        sha(rpId).copy(authData);authData[32]=5;authData.writeUInt32BE(1,33);
        const complete=await post(prefix+"login/complete",{
          email:account.email,password:account.password,challenge,
          ...(prefix===businesses?{tenantId:account.memberTenant,membershipId:account.membership}:{}),
          response:{id:account.credentialId,rawId:account.credentialId,type:"public-key",clientExtensionResults:{},response:{
            clientDataJSON:clientData.toString("base64url"),authenticatorData:authData.toString("base64url"),
            signature:sign("sha256",Buffer.concat([authData,sha(clientData)]),account.key).toString("base64url"),
          }},
        },{cookie:begin.cookies[0]!.split(";",1)[0]!,"x-csrf-token":String(begin.body.csrfToken)});
        expect(complete.body).toMatchObject({authenticated:true,scope:prefix===globals?"GLOBAL":"BUSINESS"});
        const cookie=complete.cookies.find(c=>c.startsWith(prefix===globals?"__Host-camacho_platform=":"__Host-camacho_business="));
        expect(cookie).toContain("Secure; HttpOnly; SameSite=Strict");
        return {cookie:cookie!.split(";",1)[0]!,"x-csrf-token":String(complete.body.csrfToken)};
      }
      const global = await login(globals,platform), business = await login(businesses,buyer), other = await login(businesses,otherBuyer), across = await login(businesses,acrossBuyer);
      expect((await post(globals+"session",{},global)).body).toMatchObject({targetedOffers:true});
      expect((await post(businesses+"targeted-offers/list",{},business)).body).toEqual({offers:[]});
      const scope={tenantId:tenant,companyId:company},id=uuidV7();
      const offer={...scope,id,kind:"EARLY_PAYMENT",title:"Renovación de prueba",terms:"Solo la próxima renovación anual de prueba.",
        discountPercent:10,expiresAt:new Date(Date.now()+86400000).toISOString()};
      expect((await post(globals+"targeted-offers/publish",offer,business)).status).toBe(403);
      const published=await post(globals+"targeted-offers/publish",offer,global);
      expect(published.status).toBe(200);
      expect(published.body).toMatchObject({companyName:"Comercio de prueba A",offers:[{id,status:"ACTIVE"}]});
      const delivered=await post(businesses+"targeted-offers/list",{},business);
      expect(delivered.status).toBe(200);
      expect(delivered.body).toMatchObject({offers:[{id,discountPercent:10,status:"ACTIVE"}]});
      expect((await post(businesses+"targeted-offers/list",{},other)).body).toEqual({offers:[]});
      const revoked=await post(globals+"targeted-offers/revoke",{...scope,id},global);
      expect(revoked.status).toBe(200);
      expect(revoked.body).toMatchObject({offers:[{id,status:"REVOKED"}]});
      expect((await post(businesses+"targeted-offers/list",{},business)).body).toEqual({offers:[]});
      // Campaign routing shares real GLOBAL/BUSINESS sessions, but delivery and acknowledgments are independent.
      expect((await post(globals+"session",{},global)).body).toMatchObject({offerCampaigns:true});
      const directory=await post(globals+"offer-campaigns/directory",{},global);
      expect(directory.body).toMatchObject({hasMore:false,recipients:[{companyId:company},{companyId:otherCompany},{companyId:acrossCompany}]});
      const draftOffer={kind:"EARLY_PAYMENT",title:"Aviso privado",terms:"Renovación anual de prueba, no genera cobros.",discountPercent:15,
        expiresAt:new Date(Date.now()+86400000).toISOString()};
      const alertList=businesses+"offer-alerts/list", alertAck=businesses+"offer-alerts/ack", accept=businesses+"offer-alerts/accept";
      async function seedRecurringLicense(buyerCompany:string){
        const branch=uuidV7(),provider=uuidV7(),adapter=uuidV7(),integration=uuidV7(),plan=uuidV7();
        const quote=uuidV7(),group=uuidV7(),payment=uuidV7(),collection=uuidV7(),license=uuidV7();
        const checksum="a".repeat(64),code="TEST_"+plan.slice(-12).toUpperCase();
        const actor=(await admin.query(`SELECT u.id AS user_id,s.id AS session_id FROM identity.users u
          JOIN identity.sessions s ON s.user_id=u.id WHERE u.email=$1`,[platform.email])).rows[0]!;
        // Payment and license history are synthetic. No provider call or charge.
        const dueAt=new Date(Date.now()+7*86400000).toISOString();
        const snapshot={offer:{id:plan,code,name:"Comercio Anual",profile:"CAMACHO_LICENSE_OFFER_V2",
          billing_model:"ANNUAL",deployment_mode:"HYBRID",currency_code:"COP",currency_exponent:2,price_minor:6_000_000,
          included_registers:1,additional_register_price_minor:800_000,support_price_minor:200_000,
          support_charge:"OPTIONAL_SAME_TERM",support_term_months:12,policy_reference:"TEST_ONLY",publication_scope:"PREPRODUCTION"},
          selection:{additional_registers:1,support:true}};
        await admin.query(`INSERT INTO organization.branches(id,tenant_id,company_id,name,timezone,status,created_at,updated_at)
          VALUES($1,$2,$3,'Sucursal de prueba','America/Bogota','ACTIVE',now(),now())`,[branch,tenant,buyerCompany]);
        await admin.query(`INSERT INTO integrations.provider_registry(provider_id,provider_code,display_name,integration_class,status,created_at,updated_at)
          VALUES($1,'FACTUS_PAY','Prueba','OTHER_REVIEW_REQUIRED','ACTIVE',now(),now()) ON CONFLICT(provider_code) DO NOTHING`,[provider]);
        const factus=(await admin.query("SELECT provider_id FROM integrations.provider_registry WHERE provider_code='FACTUS_PAY'")).rows[0]!.provider_id;
        await admin.query(`INSERT INTO integrations.provider_adapter_versions(provider_adapter_version_id,provider_id,adapter_code,adapter_version,contract_version,implementation_status,verification_status,created_at)
          VALUES($1,$2,$3,'1',1,'IMPLEMENTED','MOCK_TESTED',now())`,[adapter,factus,code]);
        await admin.query(`INSERT INTO integrations.external_integrations(id,tenant_id,company_id,provider_id,provider_code_snapshot,provider_adapter_version_id,environment,status,configuration_version,created_at,updated_at)
          VALUES($1,$2,$3,$4,'FACTUS_PAY',$5,'TEST','CREATED',1,now(),now())`,[integration,tenant,buyerCompany,factus,adapter]);
        const binding=uuidV7();
        await admin.query(`INSERT INTO integrations.integration_credential_bindings(id,tenant_id,company_id,integration_id,credential_reference,credential_kind,generation,status,created_at)
          VALUES($1,$2,$3,$4,$5,'API_CREDENTIAL',1,'PENDING',clock_timestamp())`,[binding,tenant,buyerCompany,integration,"secret://isolated/"+integration]);
        await admin.query(`UPDATE integrations.integration_credential_bindings SET status='ACTIVE',activated_at=clock_timestamp(),version=version+1 WHERE id=$1`,[binding]);
        for(const state of ["CREDENTIALS_CONFIGURED","AUTHENTICATED","DISCOVERING","DISCOVERY_COMPLETE","READY_FOR_REVIEW","ACTIVE"])
          await admin.query(`UPDATE integrations.external_integrations SET status=$2,updated_at=clock_timestamp(),version=version+1,
            activated_at=CASE WHEN $2='ACTIVE' THEN clock_timestamp() ELSE NULL END WHERE id=$1`,[integration,state]);
        await admin.query(`INSERT INTO licensing.plans(id,code,name,billing_model,deployment_mode,currency_code,price_minor,status,created_at,updated_at)
          VALUES($1,$2,'Comercio Anual','ANNUAL','HYBRID','COP',6000000,'DRAFT',now(),now())`,[plan,code]);
        await admin.query(`INSERT INTO subscriptions.license_quotes(id,tenant_id,company_id,merchant_tenant_id,merchant_company_id,integration_id,provider_reference,plan_id,plan_version,currency_code,total_minor,currency_exponent,included_registers,additional_registers,pricing_snapshot,terms_snapshot,entitlements_snapshot,idempotency_key,request_checksum,quote_checksum,created_by_user_id,created_by_session_id,created_at,expires_at)
          VALUES($1::uuid,$2,$3,$2,$3,$4,$5,$6,1,'COP',7000000,2,1,1,$7::jsonb,$8::jsonb,'[{"capability_code":"CASH_REGISTER","enabled":true,"limit_type":"NOT_APPLICABLE","limit_value":null}]',$1::text,$9,$9,$10,$11,now(),now()+interval '1 hour')`,
          [quote,tenant,buyerCompany,integration,collection,plan,JSON.stringify(snapshot),JSON.stringify({policy_reference:"TEST_ONLY",tax_policy_reference:"TEST_TAX",support_policy_reference:"TEST_SUPPORT",
            service_from:new Date(Date.now()-86400000).toISOString(),service_until:dueAt,support_until:dueAt,expires_at:dueAt,
            customer_verification_reference:"COMPANY:"+buyerCompany,tax_minor:0,tax_mode:"INCLUDED",currency_exponent:2}),checksum,actor.user_id,actor.session_id]);
        await admin.query(`INSERT INTO payments.payment_groups(id,tenant_id,company_id,branch_id,collection_subject_type,collection_subject_id,currency_code,expected_payable_amount,idempotency_key,request_checksum,correlation_id,created_at)
          VALUES($1::uuid,$2,$3,$4,'SUBSCRIPTION_QUOTE',$5,'COP',70000,$1::text,$6,$7,now())`,[group,tenant,buyerCompany,branch,quote,checksum,uuidV7()]);
        await admin.query(`INSERT INTO payments.payments(id,tenant_id,company_id,branch_id,payment_group_id,payment_method,expected_amount,currency_code,status,authority_type,operator_actor_type,idempotency_key,request_checksum,correlation_id,created_at,server_recorded_at)
          VALUES($1::uuid,$2,$3,$4,$5,'QR',70000,'COP','CREATED','EXTERNAL_PROVIDER_AUTHORITATIVE','SYSTEM',$1::text,$6,$7,now(),now())`,[payment,tenant,buyerCompany,branch,group,checksum,uuidV7()]);
        await admin.query("UPDATE payments.payments SET status='PENDING',version=version+1 WHERE id=$1",[payment]);
        await admin.query("UPDATE payments.payments SET status='CONFIRMED',confirmed_amount=expected_amount,confirmed_at=now(),version=version+1 WHERE id=$1",[payment]);
        await admin.query(`INSERT INTO licensing.licenses(id,tenant_id,plan_id,deployment_mode,contract_status,not_before,expires_at,policy_version,commercial_reference,created_at,updated_at)
          VALUES($1,$2,$3,'HYBRID','ACTIVE',now(),$4,'TEST_ONLY',$5,now(),now())`,[license,tenant,plan,dueAt,"SUBSCRIPTION_PAYMENT:"+payment]);
        return {dueAt,branch,integration,plan,license,selection:snapshot.selection,sessionId:actor.session_id as string};
      }
      async function campaign(audience:unknown, expectedCount:number) {
        const draft={audience,offer:draftOffer};
        const p=await post(globals+"offer-campaigns/preview",draft,global);
        expect(p.status).toBe(200);
        expect(p.body.recipients).toHaveLength(expectedCount);
        const req={...draft,id:uuidV7(),previewDigest:p.body.digest,confirm:true};
        const saved=await post(globals+"offer-campaigns/publish",req,global);
        expect(saved.status).toBe(200);
        expect(saved.body).toMatchObject({id:req.id,recipientCount:expectedCount,status:"ACTIVE"});
        expect((await post(globals+"offer-campaigns/publish",req,global)).body).toEqual(saved.body);
        expect((await post(globals+"offer-campaigns/publish",{...req,offer:{...draftOffer,title:"Texto cambiado"}},global)).status).toBe(409);
        return req.id;
      }
      const one=await campaign({mode:"ONE",recipient:scope},1);
      const forBusiness=await post(alertList,{},business);
      expect(forBusiness.body).toMatchObject({unreadCount:1,offers:[{title:"Aviso privado",unread:true}]});
      const unreadId=(forBusiness.body.offers as Array<{id:string}>)[0]!.id;
      expect((await post(alertAck,{id:unreadId},other)).body).toEqual({offers:[],unreadCount:0});
      expect((await post(alertList,{},business)).body.unreadCount).toBe(1);
      for(let i=0;i<2;i++)expect((await post(alertAck,{id:unreadId},business)).body).toMatchObject({unreadCount:0,offers:[{id:unreadId,unread:false}]});
      expect((await post(alertList,{},across)).body).toEqual({offers:[],unreadCount:0});
      expect((await post(accept,{id:unreadId},other)).status).toBe(404);
      const accepted=await post(accept,{id:unreadId},business);
      expect(accepted.status).toBe(200);
      expect(accepted.body).toMatchObject({unreadCount:0,offers:[{id:unreadId,canAccept:false,acceptedAt:expect.any(String)}]});
      expect((await post(accept,{id:unreadId},business)).body).toEqual(accepted.body);
      const alertRenewal=businesses+"offer-alerts/renewal-preview";
      expect((await post(alertRenewal,{id:unreadId},business)).body).toEqual({status:"NO_ELIGIBLE_LICENSE"});
      expect((await post(alertRenewal,{id:unreadId},other)).status).toBe(404);
      expect((await post(alertRenewal,{id:unreadId},across)).status).toBe(404);
      expect((await post(alertRenewal,{id:unreadId,discountPercent:99},business)).status).toBe(400);
      const firstPayment=await seedRecurringLicense(company);
      const estimate=await post(alertRenewal,{id:unreadId},business);
      expect(estimate.status).toBe(200);
      expect(estimate.body).toEqual({status:"PREVIEW",planName:"Comercio Anual",billingModel:"ANNUAL",currency:"COP",
        dueAt:firstPayment.dueAt,eligibleUntilExclusive:draftOffer.expiresAt,
        regularMinor:7_000_000,discountMinor:900_000,estimatedTotalMinor:6_100_000});
      const reserve=businesses+"offer-alerts/renewal-reserve";
      expect((await post(reserve,{id:unreadId},other)).status).toBe(404);
      expect((await post(reserve,{id:unreadId,discountMinor:1},business)).status).toBe(400);
      const reservations=await Promise.all([post(reserve,{id:unreadId},business),post(reserve,{id:unreadId},business)]);
      for(const response of reservations){
        expect(response.status).toBe(200);
        expect(response.body).toEqual({status:"RESERVED",paymentStatus:"NOT_REQUESTED",
          licenseId:firstPayment.license,offerId:unreadId,periodStart:firstPayment.dueAt,periodEnd:addLicenseCalendarMonths(firstPayment.dueAt,12),
          eligibleUntilExclusive:draftOffer.expiresAt,regularMinor:7_000_000,discountMinor:900_000,totalMinor:6_100_000});
      }
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.subscription_renewal_reservations")).rows[0].n).toBe(1);
      const competing=await campaign({mode:"ONE",recipient:scope},1);
      const pending=(await post(alertList,{},business)).body.offers as Array<{id:string}>;
      const secondId=pending.find(row=>row.id!==unreadId)!.id;
      expect((await post(accept,{id:secondId},business)).status).toBe(200);
      expect((await post(reserve,{id:secondId},business)).status).toBe(409);
      expect((await post(globals+"offer-campaigns/revoke",{id:one},global)).body).toMatchObject({status:"REVOKED"});
      expect((await post(reserve,{id:secondId},business)).status).toBe(200);
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.subscription_renewal_reservations")).rows[0].n).toBe(2);
      await seedRecurringLicense(company);
      expect((await post(alertRenewal,{id:secondId},business)).body).toEqual({status:"REVIEW_REQUIRED"});
      expect((await post(globals+"offer-campaigns/revoke",{id:competing},global)).status).toBe(200);
      expect((await post(alertRenewal,{id:unreadId},business)).body).toEqual({status:"REVIEW_REQUIRED"});
      const responses=await post(globals+"offer-campaigns/responses",{id:one},global);
      expect(responses.status).toBe(200);
      expect(responses.body).toMatchObject({acceptedCount:1,recipients:[{companyName:"Comercio de prueba A",acceptedAt:expect.any(String)}]});
      expect((await post(globals+"offer-campaigns/responses",{id:one},business)).status).toBe(403);
      expect((await post(alertList,{},business)).body).toMatchObject({unreadCount:0,
        offers:expect.arrayContaining([expect.objectContaining({id:unreadId,status:"REVOKED",canAccept:false,acceptedAt:expect.any(String)})])});
      expect((await post(alertRenewal,{id:unreadId},business)).body).toEqual({status:"REVIEW_REQUIRED"});
      expect((await post(reserve,{id:unreadId},business)).status).toBe(409);
      expect((await post(accept,{id:unreadId},business)).status).toBe(200); // existing receipt, not a second claim
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.commercial_offer_acceptances")).rows[0].n).toBe(2);
      const multi=await campaign({mode:"SELECTED",recipients:[scope,{tenantId:secondTenant,companyId:acrossCompany}]},2);
      expect((await post(alertList,{},business)).body.unreadCount).toBe(1);
      expect((await post(alertList,{},across)).body.unreadCount).toBe(1);
      expect((await post(alertList,{},other)).body.unreadCount).toBe(0);
      const neverAccepted=(await post(alertList,{},across)).body.offers as Array<{id:string}>;
      expect((await post(globals+"offer-campaigns/revoke",{id:multi},global)).status).toBe(200);
      expect((await post(accept,{id:neverAccepted[0]!.id},across)).status).toBe(409);
      const draft={audience:{mode:"ALL"},offer:draftOffer};
      const beforeNew=await post(globals+"offer-campaigns/preview",draft,global);
      const newCompany=uuidV7();
      await admin.query(`INSERT INTO organization.companies(id,tenant_id,trade_name,timezone,currency_code,status,created_at,updated_at)
        VALUES($1,$2,'Nuevo comercio de prueba','America/Bogota','COP','ACTIVE',now(),now())`,[newCompany,tenant]);
      expect((await post(globals+"offer-campaigns/publish",{...draft,id:uuidV7(),previewDigest:beforeNew.body.digest,confirm:true},global)).status).toBe(409);
      const all=await campaign({mode:"ALL"},4);
      for(const auth of [business,other,across])expect((await post(alertList,{},auth)).body.unreadCount).toBe(1);
      expect((await post(globals+"offer-campaigns/revoke",{id:all},global)).status).toBe(200);
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.commercial_offer_campaigns")).rows[0].n).toBe(4);
      // Full renewal of a separate commerce. It never invokes a provider.
      const paying=await seedRecurringLicense(otherCompany);
      const receiver=await campaign({mode:"ONE",recipient:{tenantId:tenant,companyId:otherCompany}},1);
      const buyerOffers=(await post(alertList,{},other)).body.offers as Array<{id:string;status:string}>;
      const offerId=buyerOffers.find(o=>o.status==="ACTIVE")!.id;
      expect((await post(accept,{id:offerId},other)).status).toBe(200);
      expect((await post(reserve,{id:offerId},other)).status).toBe(200);
      const signer=generateKeyPairSync("ed25519"),device=generateKeyPairSync("ed25519");
      const keyId="RENEWAL_TEST",deviceId=uuidV7(),installation=uuidV7(),credential=uuidV7(),register=uuidV7();
      const pem=(key:typeof signer.publicKey)=>Buffer.from(key.export({type:"spki",format:"pem"}));
      const der=(key:typeof signer.publicKey)=>key.export({type:"spki",format:"der"});
      await admin.query(`INSERT INTO licensing.trusted_signing_keys(key_id,key_purpose,environment,public_key,public_key_checksum,algorithm_id,key_status,valid_from,valid_until)
        VALUES($1,'LICENSE','PREPRODUCTION',$2,$3,'Ed25519','ACTIVE',now()-interval '1 minute',now()+interval '1 day')`,[keyId,pem(signer.publicKey),sha(der(signer.publicKey))]);
      const issuerId="RENEWAL_DEVICE_TRUST";
      await admin.query(`INSERT INTO identity.device_registry(device_id,installation_id,tenant_id,company_id,device_key_id,device_public_key,device_public_key_algorithm,status,trust_key_id,trust_key_purpose,created_at,updated_at)
        VALUES($1,$2,$3,$4,'DEV_RENEWAL',$5,'Ed25519','ACTIVE',$6,'DEVICE_TRUST',now(),now())`,[deviceId,installation,tenant,otherCompany,pem(device.publicKey),issuerId]);
      await admin.query(`INSERT INTO identity.device_credentials(credential_id,device_id,installation_id,tenant_id,company_id,device_key_id,trust_key_id,key_purpose,status,generation,issued_at,expires_at,credential_checksum,issuer_signature,created_at)
        VALUES($1,$2,$3,$4,$5,'DEV_RENEWAL',$6,'DEVICE_TRUST','ACTIVE',1,now()-interval '1 minute',now()+interval '1 day',$7,$8,now())`,
        [credential,deviceId,installation,tenant,otherCompany,issuerId,sha(credential).toString("hex"),Buffer.alloc(64)]);
      await admin.query(`INSERT INTO cash.cash_registers(id,tenant_id,company_id,branch_id,code,code_normalized,name,currency_code,status)
        VALUES($1,$2,$3,$4,'CAJA-1','caja-1','Caja de prueba','COP','ACTIVE')`,[register,tenant,otherCompany,paying.branch]);
      await admin.query(`INSERT INTO licensing.license_entitlements(id,license_id,capability_code,enabled,limit_type,source_plan_version,created_at)
        VALUES($1,$2,'CASH_REGISTER',true,'NOT_APPLICABLE',1,now())`,[uuidV7(),paying.license]);
      const grantLimits={reauthenticationMs:300000,lockTimeoutMs:3000,statementTimeoutMs:10000};
      const authority=new LicenseCapacityAuthority(runtime,businessPolicy.license_policy,{keyId,privateKey:signer.privateKey,environment:"PREPRODUCTION"},grantLimits,true);
      const allocation=await authority.allocate(paying.sessionId,{license_id:paying.license,credential_id:credential,
        allocations:[{branch_id:paying.branch,register_id:register}],idempotency_key:uuidV7(),correlation_id:uuidV7()});
      const signedDeviceRequest=()=>{
        const body=JSON.stringify({activationId:allocation.activationId}),requestId=uuidV7(),correlationId=uuidV7();
        return {body,requestId,correlationId,authorization:createDeviceRequestAuthorization({method:"POST",path:LICENSE_ACTIVATION_PATH,
          body,requestId,correlationId,credentialId:credential},device.privateKey)};
      };
      const before=await authority.activate(signedDeviceRequest());
      const quoteService=new SubscriptionQuoteContracts(runtime,[{policy_reference:"TEST_ONLY",tax_policy_reference:"TEST_TAX",
        support_policy_reference:"TEST_SUPPORT"}],{tenant_id:tenant,company_id:otherCompany,branch_id:paying.branch,
        integration_id:paying.integration},grantLimits,null,true);
      const req={id:uuidV7(),tenant_id:tenant,company_id:otherCompany,plan_id:paying.plan,plan_version:1,selection:paying.selection,
        idempotency_key:uuidV7(),correlation_id:uuidV7(),renewal:{offer_id:offerId,license_id:paying.license}};
      const checkout=await quoteService.create(paying.sessionId,req);
      expect(checkout).toMatchObject({totalMinor:6_100_000,paymentStatus:"PENDING",qr:null});
      expect(await authority.activate(signedDeviceRequest())).toMatchObject({artifact:before.artifact});
      const bank={payment_id:checkout.paymentId,bank_reference:"QA-RENEWAL-01",receiving_bank:"Banco de prueba",amount_minor:6_100_000,
        deposit_at:new Date().toISOString(),exception_reason:"Prueba aislada sin fondos externos",operator_account_observation:"Movimiento semilla verificado en prueba",
        bank_account_verified:true,customer_receipt_insufficient_acknowledged:true,correlation_id:uuidV7()};
      await expect(quoteService.confirmBankManual(paying.sessionId,{...bank,amount_minor:7_000_000})).rejects.toThrow("AMOUNT_MISMATCH");
      expect(await quoteService.confirmBankManual(paying.sessionId,bank)).toMatchObject({renewedLicenseId:paying.license,status:"CONFIRMED",idempotent:false});
      expect(await quoteService.confirmBankManual(paying.sessionId,bank)).toMatchObject({renewedLicenseId:paying.license,idempotent:true});
      expect((await post(alertList,{},other)).body).toMatchObject({offers:expect.arrayContaining([
        expect.objectContaining({id:offerId,renewalAppliedAt:expect.any(String)})])});
      expect((await post(reserve,{id:offerId},other)).status).toBe(409);
      const renewed=await authority.activate(signedDeviceRequest());
      expect(renewed.artifact?.claims).toMatchObject({license_id:paying.license,not_before:paying.dueAt,
        expires_at:new Date(Date.parse(addLicenseCalendarMonths(paying.dueAt,12))+3*86400000).toISOString()});
      expect(renewed.artifact?.claims.cash_register_capacity).toEqual(before.artifact?.claims.cash_register_capacity);
      expect(verify(null,Buffer.from(canonicalSessionTrustJson(renewed.artifact?.claims)),signer.publicKey,Buffer.from(renewed.artifact!.signature,"base64url"))).toBe(true);
      expect(await authority.activate(signedDeviceRequest())).toMatchObject({artifact:renewed.artifact});
      const proofDir=mkdtempSync(join(tmpdir(),"pos-central-capacity-"));
      try {
        const file=join(proofDir,"provision.json");
        writeFileSync(file,JSON.stringify({profile:"CAMACHO_LICENSE_CAPACITY_PROVISION_V2",keys:[before.key],artifact:before.artifact}));
        writeFileSync(file+".renewal",JSON.stringify(renewed.artifact));
        const checked=execFileSync(process.execPath,["--import","tsx","tests/helpers/central-license-capacity-probe.ts",proofDir],
          {cwd:resolve("../pos-local-service"),encoding:"utf8",windowsHide:true});
        expect(JSON.parse(checked)).toEqual({oldWasUsed:true,continuity:true,sameLicense:true,signedVersion:renewed.artifact!.claims.license_version});
      }finally{rmSync(proofDir,{recursive:true,force:true});}
      expect((await admin.query("SELECT count(*)::int n FROM subscriptions.subscription_renewal_settlements")).rows[0].n).toBe(1);
      expect((await admin.query("SELECT count(*)::int n FROM licensing.licenses")).rows[0].n).toBe(3);
      expect((await post(globals+"offer-campaigns/responses",{id:receiver},global)).body).toMatchObject({acceptedCount:1});
      expect((await post(businesses+"logout",{},business)).body).toEqual({closed:true});
      expect((await post(businesses+"targeted-offers/list",{},business)).status).toBe(401);
      expect((await admin.query("SELECT count(*)::int AS n FROM payments.payments")).rows[0].n).toBe(4);
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.license_quotes")).rows[0].n).toBe(4);
    } finally {
      if(server.listening){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
      await Promise.all([admin.end(),runtime.end()]);
    }
  },30000);
});
