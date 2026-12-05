import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer, request } from "node:https";
import { describe, expect, it } from "vitest";
import { BusinessAdministrationProvisionSchema, uuidV7 } from "@pos-platform/contracts";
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
      const businessHttp=createBusinessAdministrationHandler(runtime,businessPolicy,rejection,null,null,false,true,true,true);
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
      const responses=await post(globals+"offer-campaigns/responses",{id:one},global);
      expect(responses.status).toBe(200);
      expect(responses.body).toMatchObject({acceptedCount:1,recipients:[{companyName:"Comercio de prueba A",acceptedAt:expect.any(String)}]});
      expect((await post(globals+"offer-campaigns/responses",{id:one},business)).status).toBe(403);
      expect((await post(globals+"offer-campaigns/revoke",{id:one},global)).body).toMatchObject({status:"REVOKED"});
      expect((await post(alertList,{},business)).body).toMatchObject({unreadCount:0,offers:[{id:unreadId,status:"REVOKED",canAccept:false,acceptedAt:expect.any(String)}]});
      expect((await post(accept,{id:unreadId},business)).status).toBe(200); // existing receipt, not a second claim
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.commercial_offer_acceptances")).rows[0].n).toBe(1);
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
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.commercial_offer_campaigns")).rows[0].n).toBe(3);
      expect((await post(businesses+"logout",{},business)).body).toEqual({closed:true});
      expect((await post(businesses+"targeted-offers/list",{},business)).status).toBe(401);
      expect((await admin.query("SELECT count(*)::int AS n FROM payments.payments")).rows[0].n).toBe(0);
      expect((await admin.query("SELECT count(*)::int AS n FROM subscriptions.license_quotes")).rows[0].n).toBe(0);
    } finally {
      if(server.listening){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
      await Promise.all([admin.end(),runtime.end()]);
    }
  },30000);
});
