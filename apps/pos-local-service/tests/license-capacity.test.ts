import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LocalDatabase } from "@pos-platform/database-sqlite";
import { LICENSE_LOCAL_ACCEPTANCE_PATH, LicenseCapacityClaimsSchema, type LicenseCapacityClaims } from "@pos-platform/contracts";
import {
  LicenseCapacityGate,
  compositeLicenseCapacitySealStore,
  fileLicenseCapacitySealStore,
  readLicenseCapacityProvision,
  licenseCapacitySuccessorPath,
} from "../src/security/license-capacity-gate.js";
import { LocalSecurityLifecycle } from "../src/security/security-lifecycle.js";
import { acknowledgeLicenseLocalAcceptance, downloadLicenseCapacity } from "../src/security/license-capacity-download.js";
import { unsignedLicenseCapacityBytes } from "../src/security/license-verifier.js";

const id = (n: number) => `018f0000-0000-7000-8000-${n.toString().padStart(12,"0")}`;
const scope = {tenantId:id(1),companyId:id(2),branchId:id(3),installationId:id(4),deviceId:id(5)};
const resources: {db:LocalDatabase;dir:string}[]=[];
afterEach(()=>{for(const r of resources.splice(0)){r.db.close();rmSync(r.dir,{recursive:true,force:true});}});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),"pos-license-capacity-"));let db=LocalDatabase.open({dataDirectory:dir});
  const resource={db,dir};resources.push(resource);
  new LocalSecurityLifecycle(db).registerInitialDeviceKey("DEVICE_TEST");
  const pair=generateKeyPairSync("ed25519");
  let at=new Date("2026-10-26T12:00:00Z");
  const claims:LicenseCapacityClaims={profile:"CAMACHO_LICENSE_CAPACITY_V2",license_id:id(6),tenant_id:scope.tenantId,
    company_id:scope.companyId,installation_id:scope.installationId,device_id:scope.deviceId,mode:"HYBRID",entitlements:["CASH_REGISTER"],
    issued_at:"2026-10-26T00:00:00Z",not_before:"2026-10-26T00:00:00Z",expires_at:"2026-10-27T00:00:00Z",offline_grace_until:null,
    key_id:"LICENSE_TEST",license_version:1,plan_id:id(7),plan_version:1,
    cash_register_capacity:{included:1,paid_additional:0,allocations:[{register_id:id(8),branch_id:scope.branchId}]}};
  const path=join(dir,"public-license.json");
  const signed=(c:LicenseCapacityClaims)=>({claims:c,signature:sign(null,unsignedLicenseCapacityBytes(c),pair.privateKey).toString("base64url")});
  const provision=(c=claims,status="ACTIVE")=>({profile:"CAMACHO_LICENSE_CAPACITY_PROVISION_V2",keys:[{key_id:c.key_id,
    public_key_pem:pair.publicKey.export({type:"spki",format:"pem"}).toString(),
    spki_sha256:createHash("sha256").update(pair.publicKey.export({type:"spki",format:"der"})).digest("hex"),status}],artifact:signed(c)});
  const save=(value:unknown)=>writeFileSync(path,JSON.stringify(value));save(provision());
  const gate=()=>new LicenseCapacityGate(db,()=>readLicenseCapacityProvision(path),()=>at);
  return {get db(){return db;},dir,path,claims,gate,save,provision,setTime:(v:string)=>{at=new Date(v);},
    restart:()=>{db.close();db=LocalDatabase.open({dataDirectory:dir});resource.db=db;}};
}

it("capacity: includes one register, permits signed paid extras, rejects duplicate/excess allocations",()=>{
  const f=fixture();expect(f.gate().authorize(scope,id(8))).toBeNull();
  expect(f.gate().authorize(scope,id(9))).toBe("LICENSE_REGISTER_NOT_ALLOCATED");
  const c=structuredClone(f.claims);c.cash_register_capacity.allocations.push({register_id:id(9),branch_id:scope.branchId});
  expect(LicenseCapacityClaimsSchema.safeParse(c).success).toBe(false);
  c.cash_register_capacity.paid_additional=1;c.license_version=2;
  f.save(f.provision(c));expect(f.gate().authorize(scope,id(9))).toBeNull();
  c.cash_register_capacity.allocations[1]!.register_id=id(8);
  expect(LicenseCapacityClaimsSchema.safeParse(c).success).toBe(false);
  expect(LicenseCapacityClaimsSchema.safeParse({...f.claims,cash_register_capacity:{...f.claims.cash_register_capacity,included:3}}).success).toBe(false);
});

it("accepts a downloaded signed license only for its assigned branch and register", async () => {
  const f = fixture();
  const now = Date.now();
  const valid = {
    ...f.claims,
    issued_at: new Date(now - 60_000).toISOString(),
    not_before: new Date(now - 60_000).toISOString(),
    expires_at: new Date(now + 60_000).toISOString(),
  };
  const provision = f.provision(valid);
  rmSync(f.path);
  const origin = "https://central.example.dev";
  const activationId = id(20);
  const provider = {
    async licenseActivationAuthorization(input: { activationId: string; requestId: string; correlationId: string }) {
      return { ...input, body: JSON.stringify({ activationId: input.activationId }), authorization: "test-proof" };
    },
    requireVerifiedCredentialId: () => id(21),
  };
  const transport: typeof fetch = async (url, init) => {
    expect(String(url)).toBe(`${origin}/v1/licensing/activations/resolve`);
    expect(init?.body).toBe(JSON.stringify({ activationId }));
    return Response.json({ artifact: provision.artifact });
  };
  const input = {
    origin, activationId, provisionFile: f.path, trustKeys: provision.keys,
    binding: scope, database: f.db, provider,
    timeoutMs: 1_000, signal: new AbortController().signal,
  };
  for (const allocation of [{ branchId: id(9), registerId: id(8) }, { branchId: scope.branchId, registerId: id(9) }]) {
    await expect(downloadLicenseCapacity({ ...input, allocation }, transport))
      .rejects.toThrow("LICENSE_DOWNLOAD_ALLOCATION_REJECTED");
    expect(existsSync(f.path)).toBe(false);
  }
  const downloaded = await downloadLicenseCapacity({
    ...input, allocation: { branchId: scope.branchId, registerId: id(8) },
  }, transport);
  const payloadChecksum = createHash("sha256").update(unsignedLicenseCapacityBytes(valid)).digest("hex");
  expect(downloaded).toMatchObject({ status: "STORED", usableNow: true, payloadChecksum });
  expect(new LicenseCapacityGate(f.db, () => readLicenseCapacityProvision(f.path)).authorize(scope, id(8))).toBeNull();
  f.restart();
  expect(new LicenseCapacityGate(f.db, () => readLicenseCapacityProvision(f.path)).information(scope).status).toBe("CURRENT");

  const receipt = { activationId, payloadChecksum, receiptId: id(22), acknowledgedAt: new Date().toISOString() };
  const acknowledgment = {
    origin, activationId, payloadChecksum, timeoutMs: 1_000,
    provider: {
      async licenseLocalAcceptanceAuthorization(proof: { activationId: string; payloadChecksum: string; requestId: string; correlationId: string }) {
        return { ...proof, body: JSON.stringify({ activationId: proof.activationId, payloadChecksum: proof.payloadChecksum }), authorization: "fixture-proof" };
      },
    },
  };
  const acceptanceTransport: typeof fetch = async (url, init) => {
    expect(String(url)).toBe(origin + LICENSE_LOCAL_ACCEPTANCE_PATH);
    expect(init?.body).toBe(JSON.stringify({ activationId, payloadChecksum }));
    return Response.json(receipt);
  };
  await expect(acknowledgeLicenseLocalAcceptance(acknowledgment, acceptanceTransport)).resolves.toEqual(receipt);
  await expect(acknowledgeLicenseLocalAcceptance(acknowledgment, async () => Response.json({ ...receipt, activationId: id(23) })))
    .rejects.toThrow("LICENSE_LOCAL_ACCEPTANCE_ACK_MISMATCH");
});

it("retains the current signed permission until its replacement is usable", async () => {
  const f=fixture();
  const now=new Date("2026-10-26T12:00:00Z");
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now);
  try{
    expect(f.gate().authorize(scope,id(8))).toBeNull();
    const renewed={...f.claims,license_version:2,issued_at:now.toISOString(),
      not_before:"2026-10-26T23:59:00Z",expires_at:"2026-11-27T00:00:00Z"};
    const provision=f.provision(renewed);
    const request={origin:"https://central.example.dev",activationId:id(20),provisionFile:f.path,trustKeys:provision.keys,
      binding:scope,allocation:{branchId:scope.branchId,registerId:id(8)},database:f.db,
      provider:{
        async licenseActivationAuthorization(input:{activationId:string;requestId:string;correlationId:string}) {
          return {...input,body:JSON.stringify({activationId:input.activationId}),authorization:"test-proof"};
        },
        requireVerifiedCredentialId:()=>id(21),
      },
      timeoutMs:1000,signal:new AbortController().signal};
    const transport=async()=>Response.json({artifact:provision.artifact});
    const gap=()=>Response.json({artifact:f.provision({...renewed,not_before:"2026-10-27T00:01:00Z"}).artifact});
    await expect(downloadLicenseCapacity(request,async()=>gap())).rejects.toThrow("LICENSE_RENEWAL_CONTINUITY_REJECTED");
    expect(await downloadLicenseCapacity(request,transport)).toMatchObject({status:"STAGED",usableNow:false});
    expect(readLicenseCapacityProvision(f.path)?.artifact.claims.license_version).toBe(1);
    expect(f.gate().authorize(scope,id(8))).toBeNull();
    const cutover="2026-10-26T23:59:00Z";
    vi.setSystemTime(new Date(cutover));f.setTime(cutover);
    // A corrupt staged copy cannot become authority or shut down the still
    // valid current version. Restore the previously downloaded signed bytes.
    const stagedPath=licenseCapacitySuccessorPath(f.path);
    writeFileSync(stagedPath,JSON.stringify({...provision.artifact,claims:{...renewed,expires_at:"2027-11-27T00:00:00Z"}}));
    expect(readLicenseCapacityProvision(f.path)?.artifact.claims.license_version).toBe(1);
    expect(f.gate().authorize(scope,id(8))).toBeNull();
    writeFileSync(stagedPath,JSON.stringify(provision.artifact));
    // No network fetch is needed at the actual cutover.
    f.restart();
    expect(f.gate().authorize(scope,id(8))).toBeNull();
    expect(readLicenseCapacityProvision(f.path)?.artifact.claims.license_version).toBe(2);
    const old=async()=>Response.json({artifact:f.provision().artifact});
    await expect(downloadLicenseCapacity({...request,database:f.db},old)).rejects.toThrow("LICENSE_DOWNLOAD_ROLLBACK_OR_CONFLICT");
    f.restart();
    const after="2026-10-27T00:03:00Z";
    vi.setSystemTime(new Date(after));f.setTime(after);
    expect(f.gate().authorize(scope,id(8))).toBeNull();
    expect(readLicenseCapacityProvision(f.path)?.artifact.claims.license_version).toBe(2);
  }finally{vi.useRealTimers();}
});

it("capacity: enforces signature, key revocation, tenant/company/branch/device and expiration",()=>{
  const f=fixture();
  const altered=f.provision();altered.artifact.claims.plan_version=2;f.save(altered);
  expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_SIGNATURE_INVALID");
  f.save(f.provision());
  for(const changed of [{tenantId:id(99)},{companyId:id(99)},{branchId:id(99)},{deviceId:id(99)},{installationId:id(99)}])
    expect(f.gate().authorize({...scope,...changed},id(8))).not.toBeNull();
  f.save(f.provision(f.claims,"REVOKED"));expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_SIGNING_KEY_REVOKED");
  f.save(f.provision());f.setTime("2026-10-28T00:00:00Z");expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_EXPIRED");
});

it("capacity: database restart preserves version floor and a signature cannot clear suspension",()=>{
  const f=fixture();expect(f.gate().authorize(scope,id(8))).toBeNull();
  const newer={...f.claims,license_version:2};f.save(f.provision(newer));expect(f.gate().authorize(scope,id(8))).toBeNull();
  f.restart();
  f.save(f.provision());expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_ROLLBACK_OR_CONFLICT");
  f.save(f.provision({...newer,plan_version:2}));expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_ROLLBACK_OR_CONFLICT");
  f.save(f.provision(newer));expect(f.gate().authorize(scope,id(8))).toBeNull();
  expect(f.db.native.prepare("SELECT count(*) AS n FROM local_security_audit WHERE event_type='LICENSE_CAPACITY_ACCEPTED'").get()).toEqual({n:2});
  new LocalSecurityLifecycle(f.db).suspendLicense(f.claims.license_id,"operator");
  f.save(f.provision({...newer,license_version:3}));expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_SUSPENDED");
});

it("capacity: audit failure rolls activation back; legacy/malformed trust never grants capacity",()=>{
  const f=fixture();f.db.native.exec(`CREATE TRIGGER reject_capacity_audit BEFORE INSERT ON local_security_audit
    WHEN NEW.event_type='LICENSE_CAPACITY_ACCEPTED' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
  expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_CAPACITY_UNAVAILABLE");
  expect(f.db.native.prepare("SELECT count(*) AS n FROM local_license_activation_state").get()).toEqual({n:0});
  f.db.native.exec("DROP TRIGGER reject_capacity_audit");
  f.save({profile:"CAMACHO_LICENSE_CAPACITY_PROVISION_V2",artifact:{claims:{license_id:id(6)}}});
  expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_CAPACITY_UNAVAILABLE");
  const bad=f.provision();bad.keys[0]!.spki_sha256="0".repeat(64);f.save(bad);
  expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_CAPACITY_UNAVAILABLE");
  expect(()=>readLicenseCapacityProvision("relative.json")).toThrow();
});

it("information: signed expiry, accepted renewal, suspension and company isolation; reading never grants or renews",()=>{
  const f=fixture();expect(f.gate().information(scope).status).toBe('UNVERIFIED');
  expect(f.db.native.prepare('SELECT count(*) AS n FROM local_license_activation_state').get()).toEqual({n:0});
  expect(f.gate().authorize(scope,id(8))).toBeNull();
  const audits=()=>f.db.native.prepare("SELECT count(*) AS n FROM local_security_audit WHERE event_type='LICENSE_CAPACITY_ACCEPTED'").get();
  expect(f.gate().information(scope)).toMatchObject({status:'CURRENT',signedValidUntil:f.claims.expires_at});expect(audits()).toEqual({n:1});
  expect(f.gate().information({...scope,companyId:id(99)}).status).toBe('UNVERIFIED');
  f.setTime('2026-10-27T00:00:00.001Z');expect(f.gate().information(scope).status).toBe('EXPIRED');
  expect(f.gate().authorize(scope,id(8))).toBe('LICENSE_EXPIRED');
  const renewed={...f.claims,license_version:2,expires_at:'2026-11-27T00:00:00Z'};f.save(f.provision(renewed));
  expect(f.gate().information(scope).status).toBe('UNVERIFIED');expect(audits()).toEqual({n:1});
  expect(f.gate().authorize(scope,id(8))).toBeNull();expect(f.gate().information(scope).status).toBe('CURRENT');expect(audits()).toEqual({n:2});
  const altered=f.provision(structuredClone(renewed));altered.artifact.claims.plan_version=99;f.save(altered);expect(f.gate().information(scope).status).toBe('UNVERIFIED');
  f.save(f.provision(renewed));new LocalSecurityLifecycle(f.db).suspendLicense(f.claims.license_id,'test operator');
  expect(f.gate().information(scope).status).toBe('SUSPENDED');expect(f.gate().authorize(scope,id(8))).toBe('LICENSE_SUSPENDED');
  f.restart();expect(f.gate().information(scope).status).toBe('SUSPENDED');
  new LocalSecurityLifecycle(f.db).revokeLicense(f.claims.license_id,'test operator revocation');expect(f.gate().information(scope).status).toBe('REVOKED');
});


it("signed capacity stops at the exclusive end of the three-day term, even after restart",()=>{
  const f=fixture();
  // Central has already added 72 hours to a nominal 2026-10-24 expiry.
  // The local gate must not add another three days to signed 2026-10-27.
  expect(f.gate().authorize(scope,id(8))).toBeNull();
  f.setTime("2026-10-26T23:59:59.999Z");expect(f.gate().authorize(scope,id(8))).toBeNull();
  f.setTime("2026-10-27T00:00:00.000Z");expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_EXPIRED");
  f.restart();expect(f.gate().authorize(scope,id(8))).toBe("LICENSE_EXPIRED");
});

it("capacity: SQLite wipe with surviving seal denies silent re-accept (anti trial reset)",()=>{
  const f=fixture();
  const sealPath=join(f.dir,"license-capacity.seal");
  const sealedGate=(db:LocalDatabase)=>new LicenseCapacityGate(
    db,
    ()=>readLicenseCapacityProvision(f.path),
    ()=>new Date("2026-10-26T12:00:00Z"),
    fileLicenseCapacitySealStore(sealPath),
  );
  expect(sealedGate(f.db).authorize(scope,id(8))).toBeNull();
  expect(existsSync(sealPath)).toBe(true);
  // Append-only audit cannot be deleted in-place: simulate wipe by a fresh DB
  // while provision + seal files outside the new SQLite file remain.
  const wipedDir=mkdtempSync(join(tmpdir(),"pos-license-wipe-"));
  const wiped=LocalDatabase.open({dataDirectory:wipedDir});
  resources.push({db:wiped,dir:wipedDir});
  new LocalSecurityLifecycle(wiped).registerInitialDeviceKey("DEVICE_TEST");
  expect(sealedGate(wiped).authorize(scope,id(8))).toBe("LICENSE_WIPE_RECOVERY_REQUIRED");
  expect(wiped.native.prepare("SELECT count(*) AS n FROM local_license_activation_state").get()).toEqual({n:0});
});

it("capacity: deleting SQLite and product seal still denies when sticky machine seal remains",()=>{
  const f=fixture();
  const productSeal=join(f.dir,"license-capacity.seal");
  const stickyDir=mkdtempSync(join(tmpdir(),"pos-license-sticky-"));
  const stickySeal=join(stickyDir,"license-capacity.seal");
  const seal=compositeLicenseCapacitySealStore([
    fileLicenseCapacitySealStore(productSeal),
    fileLicenseCapacitySealStore(stickySeal),
  ]);
  const sealedGate=(db:LocalDatabase)=>new LicenseCapacityGate(
    db,
    ()=>readLicenseCapacityProvision(f.path),
    ()=>new Date("2026-10-26T12:00:00Z"),
    seal,
  );
  expect(sealedGate(f.db).authorize(scope,id(8))).toBeNull();
  expect(existsSync(productSeal)).toBe(true);
  expect(existsSync(stickySeal)).toBe(true);
  rmSync(productSeal,{force:true});
  const wipedDir=mkdtempSync(join(tmpdir(),"pos-license-wipe-dual-"));
  const wiped=LocalDatabase.open({dataDirectory:wipedDir});
  resources.push({db:wiped,dir:wipedDir});
  new LocalSecurityLifecycle(wiped).registerInitialDeviceKey("DEVICE_TEST");
  try {
    expect(sealedGate(wiped).authorize(scope,id(8))).toBe("LICENSE_WIPE_RECOVERY_REQUIRED");
  } finally {
    rmSync(stickyDir,{recursive:true,force:true});
  }
});

it("capacity: corrupted seal is not treated as missing, even with existing audit", () => {
  const f = fixture();
  const sealPath = join(f.dir, "license-capacity.seal");
  const store = fileLicenseCapacitySealStore(sealPath);
  const gate = () => new LicenseCapacityGate(f.db, () => readLicenseCapacityProvision(f.path), () => new Date("2026-10-26T12:00:00Z"), store);
  expect(gate().authorize(scope,id(8))).toBeNull();
  writeFileSync(sealPath, "{broken");
  expect(() => store.read()).toThrow("LICENSE_SEAL_INVALID");
  expect(gate().authorize(scope,id(8))).toBe("LICENSE_CAPACITY_UNAVAILABLE");
});

it("capacity: atomic replacement, strict paths and composite high-water mark", () => {
  const f = fixture();
  expect(() => fileLicenseCapacitySealStore("relative.seal")).toThrow("LICENSE_SEAL_ABSOLUTE_PATH_REQUIRED");
  const a = fileLicenseCapacitySealStore(join(f.dir, "a.seal"));
  const b = fileLicenseCapacitySealStore(join(f.dir, "b.seal"));
  const v1 = { installation_id: scope.installationId, license_id: f.claims.license_id, version: 1, digest: "a".repeat(64) };
  const v2 = { ...v1, version: 2, digest: "b".repeat(64) };
  a.write(v1); b.write(v2);
  const combined = compositeLicenseCapacitySealStore([a,b]);
  expect(combined.read()).toEqual(v2);
  expect(new LicenseCapacityGate(f.db, () => readLicenseCapacityProvision(f.path), () => new Date("2026-10-26T12:00:00Z"), combined).authorize(scope,id(8))).toBe("LICENSE_WIPE_RECOVERY_REQUIRED");
  combined.write(v2);
  expect(a.read()).toEqual(v2);
  b.write({...v2,digest:"c".repeat(64)});
  expect(() => combined.read()).toThrow("LICENSE_SEAL_CONFLICT");
});
