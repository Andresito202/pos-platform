import { describe, expect, it, vi } from "vitest";
import type { Pool } from "@pos-platform/database-postgres";
import { uuidV7 } from "@pos-platform/contracts";
import { FiscalPackagePilot } from "../src/fiscal-package-pilot.js";
import { requireLicenseAdministrator } from "../src/license-administration.js";

vi.mock("../src/license-administration.js", () => ({ requireLicenseAdministrator: vi.fn() }));
const configured = {sku:"FISCAL-PILOT-TEST",documentCount:150};
const scope={tenantId:uuidV7(),companyId:uuidV7(),orderId:"test-order"};
const id=uuidV7(),actor=uuidV7(),session=uuidV7();
const now=Date.now()-60_000;
const paidAt=new Date(now).toISOString(), expiresAt=new Date(now+365*86_400_000).toISOString();
const row={id,order_id:scope.orderId,tax_id:"90000100",sku:configured.sku,payment_reference:"test-payment",
  paid_cop:"169000",paid_at:new Date(paidAt),document_count:150,state:"AWAITING_PROVIDER",
  version:1,expires_at:null,certificate_expires_at:null};
const incoming={...scope,taxId:row.tax_id,sku:row.sku,paymentReference:row.payment_reference,amountMinor:16_900_000,
  currency:"COP",paidAt,environment:"SANDBOX"};
const evidence={...scope,expectedVersion:1,confirmedTaxId:row.tax_id,startsAt:paidAt,expiresAt,certificateExpiresAt:expiresAt,
  evidence:"FACTUS_PARTNER_PANEL",providerReference:"TEST-PACKAGE"};
function setup(lockedRow: Omit<typeof row, "expires_at" | "certificate_expires_at"> & { expires_at: Date | null; certificate_expires_at: Date | null } = row) {
  const query=vi.fn().mockImplementation(async (sql:string)=>{
    if(sql.includes("organization.companies"))return {rowCount:1};
    if(sql.includes("RETURNING *") && sql.includes("state='ENABLED'"))
      return {rows:[{...row,state:"ENABLED",version:2,expires_at:new Date(expiresAt),certificate_expires_at:new Date(expiresAt)}]};
    if(sql.includes("RETURNING *") && sql.includes("state='SUSPENDED'"))
      return {rows:[{...row,state:"SUSPENDED",version:3,expires_at:new Date(expiresAt),certificate_expires_at:new Date(expiresAt)}]};
    if(sql.includes("RETURNING *") || sql.includes("FROM fiscal.package_pilot_orders WHERE order_id="))return {rows:[lockedRow]};
    return {rowCount:1,rows:[{id}]};
  });
  const pool={connect:async()=>({query,release:()=>undefined})} as unknown as Pool;
  return {pilot:new FiscalPackagePilot(pool,configured),query};
}
describe("fiscal package pilot orchestration",()=>{
  it("records a paid intake as pending and never inserts a purchase on the service hop",async()=>{
    const {pilot,query}=setup();
    await expect(pilot.intake(incoming)).resolves.toMatchObject({state:"AWAITING_PROVIDER",version:1,documents:150});
    expect(await pilot.intake(incoming)).not.toHaveProperty("certificateExpiresAt");
    expect(query.mock.calls.some(([sql])=>sql.includes("INTO fiscal.document_package_purchases"))).toBe(false);
    await expect(pilot.intake({...incoming,amountMinor:16_900_099})).rejects.toThrow("FISCAL_PILOT_ORDER_INELIGIBLE");
    await expect(pilot.intake({...incoming,environment:"PRODUCTION"})).rejects.toThrow();
  });
  it("rejects an unidentified NIT and a non-global administrator before writing a package",async()=>{
    const {pilot,query}=setup();
    vi.mocked(requireLicenseAdministrator).mockRejectedValueOnce(Error("LICENSING_GLOBAL_LICENSE_ISSUE_REQUIRED"));
    await expect(pilot.enable(session,120000,evidence)).rejects.toThrow("FISCAL_PILOT_PLATFORM_AUTHORITY_REQUIRED");
    vi.mocked(requireLicenseAdministrator).mockResolvedValueOnce({user_id:actor} as never);
    await expect(pilot.enable(session,120000,{...evidence,confirmedTaxId:"99999999"})).rejects.toThrow("FISCAL_PILOT_NIT_MISMATCH");
    expect(query.mock.calls.some(([sql])=>sql.includes("INTO fiscal.document_package_purchases"))).toBe(false);
  });
  it("only enables after replay-safe state/version verification and records the GLOBAL actor",async()=>{
    const {pilot,query}=setup();
    vi.mocked(requireLicenseAdministrator).mockResolvedValue({user_id:actor} as never);
    await expect(pilot.enable(session,120000,{...evidence,expectedVersion:2})).rejects.toThrow("FISCAL_PILOT_TRANSITION_REJECTED");
    await expect(pilot.enable(session,120000,evidence)).resolves.toMatchObject({state:"ENABLED",version:2,certificateExpiresAt:expiresAt});
    expect(requireLicenseAdministrator).toHaveBeenCalledWith(expect.anything(),session,120000,"TENANT_INITIALIZE");
    const event=query.mock.calls.find(([sql])=>sql.includes("INSERT INTO fiscal.package_pilot_events"));
    expect(event?.[1]).toEqual([expect.any(String),scope.tenantId,scope.companyId,id,actor,2,"AWAITING_PROVIDER","ENABLED","PROVIDER_EVIDENCE_VERIFIED"]);
  });
  it("shows certificate expiry separately and does not report an active fiscal package after it expires",async()=>{
    const certificateExpiry=new Date(now);
    const {pilot}=setup({...row,state:"ENABLED",version:2,expires_at:new Date(expiresAt),certificate_expires_at:certificateExpiry});
    vi.mocked(requireLicenseAdministrator).mockResolvedValue({user_id:actor} as never);
    await expect(pilot.lookup(session,120000,scope)).resolves.toMatchObject({
      state:"EXPIRED",expiresAt,certificateExpiresAt:certificateExpiry.toISOString(),
    });
  });
  it("suspends only an enabled order and preserves its existing purchase",async()=>{
    const {pilot,query}=setup({...row,state:"ENABLED",version:2});
    vi.mocked(requireLicenseAdministrator).mockResolvedValue({user_id:actor} as never);
    const request={...scope,expectedVersion:2,reason:"CUSTOMER_REQUEST"};
    await expect(pilot.suspend(session,120000,{...request,expectedVersion:1})).rejects.toThrow("FISCAL_PILOT_TRANSITION_REJECTED");
    await expect(pilot.suspend(session,120000,request)).resolves.toMatchObject({state:"SUSPENDED",version:3});
    const event=query.mock.calls.find(([sql])=>sql.includes("INSERT INTO fiscal.package_pilot_events"));
    expect(event?.[1]).toEqual([expect.any(String),scope.tenantId,scope.companyId,id,actor,3,"ENABLED","SUSPENDED","CUSTOMER_REQUEST"]);
    expect(query.mock.calls.some(([sql])=>sql.includes("DELETE") || sql.includes("UPDATE fiscal.document_package_purchases"))).toBe(false);
  });
});
