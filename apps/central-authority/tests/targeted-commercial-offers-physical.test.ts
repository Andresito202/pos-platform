import { afterAll, describe, expect, it, vi } from "vitest";
import { uuidV7 } from "@pos-platform/contracts";
import { createPostgresPool } from "@pos-platform/database-postgres";
import { GlobalTargetedOffers, listTargetedOffersForBusiness } from "../src/targeted-commercial-offers.js";

// This test exercises the real persistence and isolation, not a WebAuthn login.
const authority = vi.hoisted(() => ({ allowed: "", user: "" }));
vi.mock("../src/license-administration.js", () => ({
  requireLicenseAdministrator: async (_: unknown, session: string) => {
    if (session !== authority.allowed) throw Error("GLOBAL_AUTHORITY_REQUIRED");
    return { user_id: authority.user };
  },
}));
const adminUrl = process.env.TARGETED_OFFERS_TEST_ADMIN_URL;
const runtimeUrl = process.env.TARGETED_OFFERS_TEST_RUNTIME_URL;
describe.skipIf(!adminUrl || !runtimeUrl)("045 targeted offers on PostgreSQL", () => {
  const admin = createPostgresPool(adminUrl!, 1);
  const runtime = createPostgresPool(runtimeUrl!, 1);
  afterAll(async()=>{await Promise.all([admin.end(),runtime.end()]);});

  it("publishes only once, separates tenants and companies, restricts roles, and preserves withdrawal history", async () => {
    expect((await admin.query("SELECT current_database() AS db")).rows[0].db).toBe("targeted_offers_test");
    expect((await runtime.query("SELECT current_user AS role")).rows[0].role).toBe("pos_platform_app");
    const tenant=uuidV7(),otherTenant=uuidV7(),company=uuidV7(),sameTenantCompany=uuidV7(),otherCompany=uuidV7();
    const user=uuidV7();authority.allowed=uuidV7();authority.user=user;
    const adminMember=uuidV7(),otherMember=uuidV7(),otherTenantMember=uuidV7(),cashierMember=uuidV7();
    await admin.query(`INSERT INTO identity.users(id,email,email_normalized,full_name,status,created_at,updated_at)
      VALUES($1,$2,$2,'Synthetic owner','ACTIVE',now(),now())`,[user,`${user}@example.invalid`]);
    for (const id of [tenant,otherTenant]) await admin.query(`INSERT INTO tenancy.tenants(id,name,status,created_at,updated_at)
      VALUES($1,$2,'ACTIVE',now(),now())`,[id,id]);
    for (const [tenantId,companyId,name] of [[tenant,company,"Comercio A"],[tenant,sameTenantCompany,"Comercio B"],[otherTenant,otherCompany,"Comercio C"]]) {
      await admin.query(`INSERT INTO organization.companies(id,tenant_id,trade_name,timezone,currency_code,status,created_at,updated_at)
        VALUES($1,$2,$3,'America/Bogota','COP','ACTIVE',now(),now())`,[companyId,tenantId,name]);
    }
    for(const [tenantId,companyId,member,role] of [
      [tenant,company,adminMember,"GENERAL_ADMIN"],[tenant,sameTenantCompany,otherMember,"OWNER"],
      [otherTenant,otherCompany,otherTenantMember,"GENERAL_ADMIN"],[tenant,company,cashierMember,"CASHIER"],
    ]) {
      // Separate users satisfy unique active membership per tenant and keep fixture authority distinct.
      const memberUser=uuidV7();
      await admin.query(`INSERT INTO identity.users(id,email,email_normalized,full_name,status,created_at,updated_at)
        VALUES($1,$2,$2,'Synthetic member','ACTIVE',now(),now())`,[memberUser,`${memberUser}@example.invalid`]);
      await admin.query(`INSERT INTO tenancy.tenant_memberships
        (id,tenant_id,user_id,membership_type,status,created_by_actor_type,created_at,activated_at)
        VALUES($1,$2,$3,$4,'ACTIVE','SYSTEM',now(),now())`,[member,tenantId,memberUser,role==="OWNER"?"OWNER":role==="CASHIER"?"MEMBER":"ADMIN"]);
      const assignment=await admin.query(`INSERT INTO "authorization".user_role_assignments
        (id,tenant_id,tenant_membership_id,role_id,company_id,status,valid_from,created_at,created_by_actor_type)
        SELECT $1,$2,$3,r.id,$4,'ACTIVE',now(),now(),'SYSTEM' FROM "authorization".roles r
        WHERE r.code=$5 AND r.status='ACTIVE' AND r.scope_type='BUSINESS'`,[uuidV7(),tenantId,member,companyId,role]);
      expect(assignment.rowCount).toBe(1);
    }
    const global=new GlobalTargetedOffers(runtime,{lockTimeoutMs:2000,statementTimeoutMs:4000,maximumReauthenticationAgeMs:60000});
    const id=uuidV7(),scope={tenantId:tenant,companyId:company};
    const input={...scope,id,kind:"EARLY_PAYMENT",title:"Beneficio de renovación",terms:"Aplica a la propuesta anual indicada.",discountPercent:10,
      expiresAt:new Date(Date.now()+86400000).toISOString()};
    await expect(global.execute("invalid","publish",input)).rejects.toThrow("GLOBAL_AUTHORITY_REQUIRED");
    await expect(global.execute(authority.allowed,"publish",{...input,discountPercent:11})).rejects.toThrow("TARGETED_OFFER_INVALID");
    await expect(global.execute(authority.allowed,"publish",{...input,companyId:otherCompany})).rejects.toThrow("TARGETED_OFFER_COMPANY_NOT_FOUND");
    expect((await global.execute(authority.allowed,"publish",input)).offers).toHaveLength(1);
    expect((await global.execute(authority.allowed,"publish",input)).offers).toHaveLength(1);
    await expect(global.execute(authority.allowed,"publish",{...input,title:"Otra propuesta"})).rejects.toThrow("TARGETED_OFFER_EXPIRY_OR_RETRY_CONFLICT");
    const expiredId=uuidV7();
    await admin.query(`INSERT INTO subscriptions.targeted_commercial_offers
        (id,tenant_id,company_id,kind,title,terms,discount_percent,published_by,published_at,expires_at)
      VALUES($1,$2,$3,'SPECIAL_OFFER','Oferta antigua','Promoción ya vencida',5,$4,now()-interval '2 days',now()-interval '1 day')`,[expiredId,tenant,company,user]);

    async function inbox(tenantId:string,membershipId:string){
      const c=await runtime.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
        return (await listTargetedOffersForBusiness(c,{tenantId,membershipId,sessionId:uuidV7(),userId:user})).offers;
      } finally {await c.query("ROLLBACK");c.release();}
    }
    expect((await inbox(tenant,adminMember)).map(o=>o.id)).toEqual([id]);
    const business = await runtime.connect();
    try {
      await business.query("BEGIN");
      await business.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.targeted_offer_reader',$2,true)",[tenant,adminMember]);
      const attempted = await business.query(`UPDATE subscriptions.targeted_commercial_offers
        SET revoked_at=statement_timestamp(),revoked_by=$2 WHERE id=$1`,[id,user]);
      expect(attempted.rowCount).toBe(0);
    } finally {await business.query("ROLLBACK");business.release();}
    expect(await inbox(tenant,otherMember)).toEqual([]);
    expect(await inbox(otherTenant,otherTenantMember)).toEqual([]);
    expect(await inbox(tenant,cashierMember)).toEqual([]);
    expect(await inbox(tenant,uuidV7())).toEqual([]);
    expect((await global.execute(authority.allowed,"revoke",{...scope,id})).offers.find(o=>o.id===id)?.status).toBe("REVOKED");
    expect((await global.execute(authority.allowed,"revoke",{...scope,id})).offers.find(o=>o.id===id)?.status).toBe("REVOKED");
    expect(await inbox(tenant,adminMember)).toEqual([]);
    expect((await global.execute(authority.allowed,"list",scope)).offers.map(o=>o.status).sort()).toEqual(["EXPIRED","REVOKED"]);
  },20000);
});
