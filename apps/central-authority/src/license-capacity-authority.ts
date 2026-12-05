import {createHash,createPublicKey,sign,type KeyObject} from "node:crypto";
import {LicenseAllocationRequestSchema,LicenseActivationPolicySchema,LicenseCapacityClaimsSchema,canonicalSessionTrustJson,uuidV7,UuidSchema,
  CommercialPaidOrderBindingSchema,CommercialOrderActivationStatusRequestSchema,CommercialOrderActivationStatusResponseSchema,
  LICENSE_LOCAL_ACCEPTANCE_PATH,LicenseLocalAcceptanceRequestSchema,LicenseLocalAcceptanceReceiptSchema,
  LicenseAssignmentContextSchema,LicenseAssignmentContextRequestSchema,LicenseActivationPageRequestSchema,LicenseActivationPageSchema,SignedLicenseCapacityRevocationSchema,isLicenseSectorEntitlement,type LicenseActivationPolicy,type SignedLicenseCapacity} from "@pos-platform/contracts";
import {PostgresDeviceProofReplayVerifier,type DeviceProofRequest,type Pool,type PoolClient} from "@pos-platform/database-postgres";
import {reserveCashRegisterLicense,requireActiveBoundRegisters} from "./cash-register-license-binding.js";
import {findPaidCommercialOrder} from "./commercial-portal-bridge/paid-order-source.js";
import {requireLicenseAdministrator} from "./license-administration.js";

export const LICENSE_ACTIVATION_PATH="/v1/licensing/activations/resolve";
class ActivationPossession extends PostgresDeviceProofReplayVerifier{
  consume(request:DeviceProofRequest){return this.verifyTargetAndConsume(request,LICENSE_ACTIVATION_PATH);}
  consumeLocalAcceptance(request: DeviceProofRequest) {
    return this.verifyTargetAndConsume(request, LICENSE_LOCAL_ACCEPTANCE_PATH);
  }
}
const bytes=(v:unknown)=>Buffer.from(canonicalSessionTrustJson(v));
const checksum=(v:unknown)=>createHash("sha256").update(bytes(v)).digest();

/** Canonical Licensing state, not a second identity or a device-count license.
 * GLOBAL allocates paid register IDs; only the exact live DEV003 credential
 * can activate/download. Cash still resolves actual register existence/scope.
 * No historical allocation is freed while an offline artifact might survive. */
export class LicenseCapacityAuthority{
  private readonly policy:LicenseActivationPolicy;
  private readonly possession:ActivationPossession;
  constructor(private readonly pool:Pool,policy:unknown,private readonly signer:{keyId:string;privateKey:KeyObject;environment:"PREPRODUCTION"|"PRODUCTION"},
    private readonly limits:{reauthenticationMs:number;lockTimeoutMs:number;statementTimeoutMs:number},
    private readonly renewalCollectionEnabled=false){
    this.policy=LicenseActivationPolicySchema.parse(policy);
    if(signer.privateKey.type!=="private"||signer.privateKey.asymmetricKeyType!=="ed25519"||!signer.keyId||
      !Object.values(limits).every(n=>Number.isSafeInteger(n)&&n>0)||limits.statementTimeoutMs<=limits.lockTimeoutMs)throw Error("LICENSE_ACTIVATION_EXPLICIT_POLICY_REQUIRED");
    if(renewalCollectionEnabled&&signer.environment!=="PREPRODUCTION")throw Error("LICENSE_RENEWAL_PREPRODUCTION_REQUIRED");
    this.possession=new ActivationPossession(pool);
  }
  private async transaction<T>(work:(c:PoolClient)=>Promise<T>){
    const c=await this.pool.connect();try{await c.query("BEGIN");
      await c.query("SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true),set_config('app.tenant_id','',true)",
        [`${this.limits.lockTimeoutMs}ms`,`${this.limits.statementTimeoutMs}ms`]);
      if((await c.query("SELECT current_user='pos_platform_app' AS ok")).rows[0]?.ok!==true)throw Error("LICENSE_CENTRAL_ROLE_REQUIRED");
      const result=await work(c);await c.query("COMMIT");return result;
    }catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
  }
  private async trustedKey(c:PoolClient){
    const row=(await c.query("SELECT * FROM licensing.lock_active_signing_key($1,$2)",[this.signer.keyId,this.signer.environment])).rows[0];
    const pub=createPublicKey(this.signer.privateKey),pem=pub.export({type:"spki",format:"pem"});
    if(!row||!createHash("sha256").update(pub.export({type:"spki",format:"der"})).digest().equals(row.public_key_checksum)||
      !createPublicKey(row.public_key).export({type:"spki",format:"der"}).equals(pub.export({type:"spki",format:"der"})))throw Error("LICENSE_REGISTERED_SIGNING_KEY_REQUIRED");
    return {key_id:this.signer.keyId,public_key_pem:String(pem),spki_sha256:row.public_key_checksum.toString("hex"),status:"ACTIVE" as const};
  }
  private async source(c:PoolClient,licenseId:string,credentialId:string){
    // Serialize all issuers for this license before quota/version decisions.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["license-capacity:"+licenseId]);
    const license=(await c.query("SELECT tenant_id,commercial_reference FROM licensing.licenses WHERE id=$1 FOR UPDATE",[licenseId])).rows[0];
    if(!license)throw Error("LICENSE_PAID_CURRENT_BINDING_REQUIRED");
    await c.query("SELECT set_config('app.tenant_id',$1,true)",[license.tenant_id]);
    const commercial = this.signer.environment === "PREPRODUCTION" && license.commercial_reference?.startsWith("COMMERCIAL_ORDER:")
      ? await findPaidCommercialOrder(c, licenseId, this.policy) : null;
    const row = commercial ? (await c.query(`
      SELECT l.*,d.company_id,d.device_id,d.installation_id,dc.credential_id,clock_timestamp() AS server_now,
        $4::bigint AS plan_version,1 AS included_registers,0 AS additional_registers,
        jsonb_build_object('policy_reference','COMMERCIAL_ORDER_V1') AS terms_snapshot
      FROM licensing.licenses l
      JOIN identity.device_registry d ON d.tenant_id=l.tenant_id AND d.company_id=$3 AND d.status='ACTIVE'
      JOIN identity.device_credentials dc ON dc.device_id=d.device_id AND dc.installation_id=d.installation_id
        AND dc.tenant_id=d.tenant_id AND dc.company_id=d.company_id
        AND dc.device_key_id=d.device_key_id AND dc.trust_key_id=d.trust_key_id AND dc.status='ACTIVE'
        AND dc.key_purpose='DEVICE_TRUST' AND dc.issued_at<=clock_timestamp() AND dc.expires_at>clock_timestamp()
      WHERE l.id=$1 AND dc.credential_id=$2 FOR SHARE OF dc,d`,
      [licenseId,credentialId,commercial.id,commercial.plan_version])).rows[0]
      : (await c.query(`SELECT l.*,q.company_id,q.plan_version,q.included_registers,q.additional_registers,q.terms_snapshot,
      d.device_id,d.installation_id,dc.credential_id,clock_timestamp() AS server_now FROM licensing.licenses l
      JOIN payments.payments p ON l.commercial_reference='SUBSCRIPTION_PAYMENT:'||p.id::text AND p.status='CONFIRMED'
      JOIN payments.payment_groups g ON g.id=p.payment_group_id AND g.collection_subject_type='SUBSCRIPTION_QUOTE'
      JOIN subscriptions.license_quotes q ON q.id=g.collection_subject_id AND q.tenant_id=l.tenant_id AND q.plan_id=l.plan_id
      JOIN identity.device_registry d ON d.tenant_id=l.tenant_id AND d.company_id=q.company_id AND d.status='ACTIVE'
      JOIN identity.device_credentials dc ON dc.device_id=d.device_id AND dc.installation_id=d.installation_id AND dc.tenant_id=d.tenant_id
        AND dc.company_id=d.company_id AND dc.device_key_id=d.device_key_id AND dc.trust_key_id=d.trust_key_id
        AND dc.status='ACTIVE' AND dc.key_purpose='DEVICE_TRUST' AND dc.issued_at<=clock_timestamp() AND dc.expires_at>clock_timestamp()
      JOIN organization.companies co ON co.id=q.company_id AND co.tenant_id=q.tenant_id AND co.status='ACTIVE'
      JOIN tenancy.tenants t ON t.id=q.tenant_id AND t.status='ACTIVE'
      WHERE l.id=$1 AND dc.credential_id=$2 AND l.contract_status IN ('ACTIVE','PAST_DUE') FOR UPDATE OF l FOR SHARE OF dc,d,p,co,t`,[licenseId,credentialId])).rows[0];
    if(!row||row.included_registers!==1||row.terms_snapshot.policy_reference!==row.policy_version||
      !this.policy.accepted_contract_policy_references.includes(row.policy_version))throw Error("LICENSE_PAID_CURRENT_BINDING_REQUIRED");
    const now=(row.server_now as Date).getTime(),nominal=row.expires_at===null?null:(row.expires_at as Date).getTime();
    if(row.deployment_mode==="LOCAL_PERPETUAL"?(nominal!==null||row.contract_status!=="ACTIVE"):(nominal===null))throw Error("LICENSE_TERM_MODE_MISMATCH");
    const end=nominal===null?null:nominal+(commercial ? 0 : this.policy.subscription_grace_days*86400000);
    if(end!==null&&now>=end)throw Error("LICENSE_TERM_EXPIRED");
    return {...row,commercialOrder:commercial !== null,effectiveExpiry:end===null?null:new Date(end).toISOString()};
  }
  private async audit(c:PoolClient,action:string,resource:string,correlation:string,payload:unknown,actor?:{user_id:string;sessionId:string}){
    // Device events use their canonical ledger; GLOBAL events remain GLOBAL.
    if(!actor)return;
    await c.query(`INSERT INTO audit.audit_events(id,actor_type,actor_id,session_id,action_code,resource_type,resource_reference_kind,resource_id,
      correlation_id,schema_version,reported_at,server_recorded_at,result,new_value,payload_checksum)
      VALUES($1,'PLATFORM_ACCOUNT',$2,$3,$4,'LICENSE_ACTIVATION','INSTANCE',$5,$6,1,clock_timestamp(),clock_timestamp(),'SUCCEEDED',$7::jsonb,$8)`,
      [uuidV7(),actor.user_id,actor.sessionId,action,resource,correlation,bytes(payload).toString(),checksum(payload).toString("hex")]);
  }
  async allocate(sessionId:string,input:unknown){
    UuidSchema.parse(sessionId);const r=LicenseAllocationRequestSchema.parse(input);
    return this.transaction(async c=>{
      const actor=await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs);await this.trustedKey(c);
      const source=await this.source(c,r.license_id,r.credential_id);
      const payload={license_id:r.license_id,credential_id:r.credential_id,allocations:[...r.allocations].sort((a,b)=>a.register_id.localeCompare(b.register_id)),policy:this.policy};
      const old=(await c.query("SELECT * FROM licensing.license_activations WHERE tenant_id=$1 AND idempotency_key=$2",[source.tenant_id,r.idempotency_key])).rows[0];
      if(old){if(!checksum(payload).equals(old.request_checksum)||old.signing_key_id!==this.signer.keyId)throw Error("LICENSE_ALLOCATION_IDEMPOTENCY_CONFLICT");
        return {activationId:String(old.id),status:String(old.activation_status),idempotent:true};}
      for(const a of r.allocations)if((await c.query("SELECT id FROM organization.branches WHERE id=$1 AND tenant_id=$2 AND company_id=$3 AND status='ACTIVE' FOR SHARE",[a.branch_id,source.tenant_id,source.company_id])).rowCount!==1)
        throw Error("LICENSE_REGISTER_BRANCH_SCOPE_REJECTED");
      for(const a of [...r.allocations].sort((x,y)=>x.register_id.localeCompare(y.register_id))){
        const register=await c.query(
          `SELECT id FROM cash.cash_registers
           WHERE id=$1
             AND tenant_id=$2
             AND company_id=$3
             AND branch_id=$4
             AND status='ACTIVE'
           FOR SHARE`,
          [a.register_id,source.tenant_id,source.company_id,a.branch_id]
        );

        if(register.rowCount!==1)
          throw Error("LICENSE_ACTIVE_REGISTER_REQUIRED");
      }

      const held=(await c.query("SELECT request_payload,device_id,installation_id FROM licensing.license_activations WHERE license_id=$1",[r.license_id])).rows;
      if (source.commercialOrder && held.some(existing =>
          existing.device_id !== source.device_id || existing.installation_id !== source.installation_id)) {
        throw Error("LICENSE_COMMERCIAL_DEVICE_TRANSFER_REQUIRES_RELEASE_PROTOCOL");
      }
      const registers=new Map<string,string>();
      for(const list of [...held.map(h=>h.request_payload.allocations),r.allocations])for(const a of list){
        if(registers.has(a.register_id)&&registers.get(a.register_id)!==a.branch_id)throw Error("LICENSE_REGISTER_REALLOCATION_REQUIRES_RELEASE_PROTOCOL");
        registers.set(a.register_id,a.branch_id);
      }
      if(registers.size>1+source.additional_registers)throw Error("LICENSE_PAID_REGISTER_CAPACITY_EXCEEDED");
      await reserveCashRegisterLicense(c,{tenantId:source.tenant_id,companyId:source.company_id,licenseId:r.license_id,
        capacity:1+Number(source.additional_registers)},r.allocations);
      const version=Number(source.current_version)+1;if(!Number.isSafeInteger(version))throw Error("LICENSE_VERSION_EXHAUSTED");
      const activationId=uuidV7();
      await c.query(`INSERT INTO licensing.license_activations(id,license_id,tenant_id,company_id,device_id,installation_id,credential_id,
        activation_status,payload_version,license_version,request_payload,request_checksum,idempotency_key,signing_key_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING',2,$8,$9::jsonb,$10,$11,$12)`,[activationId,r.license_id,source.tenant_id,source.company_id,
          source.device_id,source.installation_id,source.credential_id,version,bytes(payload).toString(),checksum(payload),r.idempotency_key,this.signer.keyId]);
      await c.query("UPDATE licensing.licenses SET current_version=$2,version=version+1,updated_at=clock_timestamp() WHERE id=$1",[r.license_id,version]);
      await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs);
      await this.audit(c,"LICENSE_REGISTERS_ALLOCATED",activationId,r.correlation_id,payload,{user_id:actor.user_id,sessionId});
      return {activationId,status:"PENDING",idempotent:false};
    });
  }
  private async renewedArtifact(c:PoolClient,a:Record<string,any>,source:Record<string,any>):Promise<SignedLicenseCapacity|null>{
    if(!this.renewalCollectionEnabled||source.commercialOrder||source.deployment_mode!=="HYBRID")return null;
    await c.query("SELECT set_config('app.targeted_offer_campaign','GLOBAL',true)");
    try{
      const paid=(await c.query(`SELECT rc.quote_id,r.period_start,r.period_end
        FROM subscriptions.subscription_renewal_collections rc
        JOIN subscriptions.subscription_renewal_settlements st ON st.quote_id=rc.quote_id
        JOIN subscriptions.subscription_renewal_reservations r ON (r.tenant_id,r.license_id,r.period_start,r.offer_id)=(rc.tenant_id,rc.license_id,rc.period_start,rc.offer_id)
        WHERE rc.license_id=$1 AND rc.tenant_id=$2 AND rc.company_id=$3 AND r.period_end=$4`,
        [a.license_id,a.tenant_id,a.company_id,source.expires_at])).rows[0];
      if(!paid)return null;
      await requireActiveBoundRegisters(c,{tenantId:a.tenant_id,companyId:a.company_id,licenseId:a.license_id},a.request_payload.allocations);
      const old=(await c.query(`SELECT canonical_payload,signature FROM licensing.license_capacity_successors
        WHERE activation_id=$1 AND renewal_quote_id=$2`,[a.id,paid.quote_id])).rows[0];
      if(old)return {claims:LicenseCapacityClaimsSchema.parse(old.canonical_payload),signature:old.signature.toString("base64url")};
      const prior=(await c.query(`SELECT canonical_payload FROM licensing.license_capacity_successors
        WHERE activation_id=$1 ORDER BY license_version DESC LIMIT 1`,[a.id])).rows[0]?.canonical_payload??a.canonical_payload;
      const previous=LicenseCapacityClaimsSchema.parse(prior);
      const effective=(source.effectiveExpiry as string);
      if(!previous.expires_at||effective<=previous.expires_at||
        (paid.period_start as Date).getTime()>Date.parse(previous.expires_at))throw Error("LICENSE_RENEWAL_CONTINUITY_REJECTED");
      const version=Number(source.current_version)+1;if(!Number.isSafeInteger(version))throw Error("LICENSE_VERSION_EXHAUSTED");
      const at=(source.server_now as Date).toISOString();
      const claims=LicenseCapacityClaimsSchema.parse({...previous,issued_at:at,
        not_before:new Date(Math.max((paid.period_start as Date).getTime(),(source.server_now as Date).getTime())).toISOString(),
        expires_at:effective,license_version:version});
      // If the device only asks after the old permit expired, issue normally;
      // a future permit, by contrast, always overlaps the preceding one.
      const signature=sign(null,bytes(claims),this.signer.privateKey);
      await c.query(`INSERT INTO licensing.license_capacity_successors
        (activation_id,license_id,renewal_quote_id,license_version,canonical_payload,payload_checksum,signature)
        VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)`,[a.id,a.license_id,paid.quote_id,version,bytes(claims).toString(),checksum(claims),signature]);
      await c.query("UPDATE licensing.licenses SET current_version=$2,version=version+1,updated_at=clock_timestamp() WHERE id=$1",[a.license_id,version]);
      return {claims,signature:signature.toString("base64url")};
    }finally{await c.query("SELECT set_config('app.targeted_offer_campaign','',true)");}
  }

  async activate(input:DeviceProofRequest){
    if(typeof input.body!=="string"||Buffer.byteLength(input.body)>16384)throw Error("LICENSE_ACTIVATION_REQUEST_REJECTED");
    const r=JSON.parse(input.body) as Record<string,unknown>;
    if(!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).length!==1||!UuidSchema.safeParse(r.activationId).success)throw Error("LICENSE_ACTIVATION_REQUEST_REJECTED");
    // Existing 012 consumes proof before issuance. Any later failure burns the
    // proof; retry requires fresh possession, never replaying an ambiguous call.
    const binding=await this.possession.consume(input);if(!binding)throw Error("LICENSE_FRESH_POSSESSION_REQUIRED");
    return this.transaction(async c=>{
      let initial=(await c.query("SELECT license_id FROM licensing.license_activations WHERE id=$1 AND credential_id=$2",[r.activationId,binding.credentialId])).rows[0];
      if(!initial)throw Error("LICENSE_ACTIVATION_CREDENTIAL_MISMATCH");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["license-capacity:"+initial.license_id]);
      await c.query("SELECT id FROM licensing.licenses WHERE id=$1 FOR UPDATE",[initial.license_id]);
      initial=(await c.query("SELECT * FROM licensing.license_activations WHERE id=$1 FOR SHARE",[r.activationId])).rows[0];
      if(initial.activation_status==='REVOKED'){
        if(initial.tenant_id!==binding.tenantId||initial.company_id!==binding.companyId||initial.device_id!==binding.deviceId||initial.installation_id!==binding.installationId)throw Error("LICENSE_REVOCATION_BINDING_REJECTED");
        const revoked=(await c.query("SELECT canonical_payload,signature FROM licensing.license_revocations WHERE activation_id=$1",[initial.id])).rows[0];
        if(!revoked)throw Error("LICENSE_REVOCATION_EVIDENCE_REQUIRED");
        return {revocation:SignedLicenseCapacityRevocationSchema.parse({claims:revoked.canonical_payload,signature:revoked.signature.toString("base64url")}),idempotent:true};
      }
      const source=await this.source(c,initial.license_id,binding.credentialId),key=await this.trustedKey(c);
      const a=(await c.query("SELECT * FROM licensing.license_activations WHERE id=$1 FOR UPDATE",[r.activationId])).rows[0];
      if(!a||a.activation_status==='REVOKED'||a.signing_key_id!==this.signer.keyId||a.tenant_id!==binding.tenantId||a.company_id!==binding.companyId||
        a.device_id!==binding.deviceId||a.installation_id!==binding.installationId||!checksum(a.request_payload).equals(a.request_checksum)||
        canonicalSessionTrustJson(a.request_payload.policy)!==canonicalSessionTrustJson(this.policy))throw Error("LICENSE_ACTIVATION_BINDING_OR_POLICY_REJECTED");
      if(a.activation_status==='ACTIVE'){
        const renewed=await this.renewedArtifact(c,a,source);
        return {artifact:renewed??{claims:a.canonical_payload,signature:a.signature.toString("base64url")} as SignedLicenseCapacity,key,idempotent:true};
      }
      // A reservation can outlive retirement for offline safety. It must not
      // authorize a new signature after the master was retired meanwhile.
      await requireActiveBoundRegisters(c,{tenantId:a.tenant_id,companyId:a.company_id,licenseId:a.license_id},a.request_payload.allocations);
      const contracted=(await c.query("SELECT capability_code FROM licensing.license_entitlements WHERE license_id=$1 AND enabled=true ORDER BY capability_code FOR SHARE",[a.license_id])).rows
        .map(e=>String(e.capability_code));
      // Sector modules are local-first; project contracted SECTOR_* even when the
      // activation policy allowlist only names CASH_REGISTER historically.
      const entitlements=contracted.filter(code=>this.policy.offline_capabilities.includes(code)||isLicenseSectorEntitlement(code));
      if(!entitlements.includes("CASH_REGISTER"))throw Error("LICENSE_CASH_REGISTER_ENTITLEMENT_REQUIRED");
      const now=(await c.query("SELECT clock_timestamp() AS at")).rows[0].at as Date;
      const claims=LicenseCapacityClaimsSchema.parse({profile:"CAMACHO_LICENSE_CAPACITY_V2",license_id:a.license_id,tenant_id:a.tenant_id,company_id:a.company_id,
        installation_id:a.installation_id,device_id:a.device_id,mode:source.deployment_mode,entitlements,issued_at:now.toISOString(),
        not_before:new Date(Math.max(now.getTime(),(source.not_before as Date).getTime())).toISOString(),expires_at:source.effectiveExpiry,
        offline_grace_until:null,key_id:this.signer.keyId,license_version:Number(a.license_version),plan_id:source.plan_id,plan_version:Number(source.plan_version),
        cash_register_capacity:{included:1,paid_additional:source.additional_registers,allocations:a.request_payload.allocations}});
      const signature=sign(null,bytes(claims),this.signer.privateKey);
      await c.query("UPDATE licensing.license_activations SET activation_status='ACTIVE',canonical_payload=$2::jsonb,payload_checksum=$3,signature=$4,issued_at=$5 WHERE id=$1",
        [a.id,bytes(claims).toString(),checksum(claims),signature,now]);
      await c.query(`INSERT INTO identity.device_authentication_events(id,device_id,credential_id,tenant_id,company_id,installation_id,result,reason_code,correlation_id,occurred_at,evidence_checksum)
        VALUES($1,$2,$3,$4,$5,$6,'ACCEPTED','LICENSE_CAPACITY_ACTIVATED',$7,clock_timestamp(),$8)`,[uuidV7(),binding.deviceId,binding.credentialId,binding.tenantId,binding.companyId,binding.installationId,input.correlationId,checksum(claims).toString("hex")]);
      return {artifact:{claims,signature:signature.toString("base64url")},key,idempotent:false};
    });
  }
  async acknowledgeLocalAcceptance(input: DeviceProofRequest) {
    if (this.signer.environment !== "PREPRODUCTION") throw Error("LICENSE_LOCAL_ACCEPTANCE_PREPRODUCTION_REQUIRED");
    const request = LicenseLocalAcceptanceRequestSchema.parse(JSON.parse(input.body));
    const binding = await this.possession.consumeLocalAcceptance(input);
    if (!binding) throw Error("LICENSE_FRESH_POSSESSION_REQUIRED");
    return this.transaction(async c => {
      const initial = (await c.query(
        "SELECT license_id FROM licensing.license_activations WHERE id=$1 AND credential_id=$2",
        [request.activationId, binding.credentialId],
      )).rows[0];
      if (!initial) throw Error("LICENSE_ACTIVATION_CREDENTIAL_MISMATCH");

      // source locks the license and revalidates its live contract and device.
      const source = await this.source(c, initial.license_id, binding.credentialId);
      await this.trustedKey(c);
      const activation = (await c.query(
        "SELECT * FROM licensing.license_activations WHERE id=$1 FOR SHARE",
        [request.activationId],
      )).rows[0];
      if (!activation || activation.activation_status !== "ACTIVE" ||
          activation.tenant_id !== binding.tenantId || activation.company_id !== binding.companyId ||
          activation.device_id !== binding.deviceId || activation.installation_id !== binding.installationId ||
          activation.credential_id !== binding.credentialId || activation.signing_key_id !== this.signer.keyId) {
        throw Error("LICENSE_LOCAL_ACCEPTANCE_BINDING_REJECTED");
      }

      const payload=activation.payload_checksum?.toString("hex")===request.payloadChecksum?activation.canonical_payload:
        this.renewalCollectionEnabled?(await c.query(`SELECT canonical_payload FROM licensing.license_capacity_successors
          WHERE activation_id=$1 AND encode(payload_checksum,'hex')=$2`,[request.activationId,request.payloadChecksum])).rows[0]?.canonical_payload:null;
      if(!payload)throw Error("LICENSE_LOCAL_ACCEPTANCE_BINDING_REJECTED");
      const claims = LicenseCapacityClaimsSchema.parse(payload);
      const now = (source.server_now as Date).getTime();
      if (now < Date.parse(claims.not_before) || (claims.expires_at !== null && now >= Date.parse(claims.expires_at))) {
        throw Error("LICENSE_LOCAL_ACCEPTANCE_ARTIFACT_NOT_CURRENT");
      }
      await requireActiveBoundRegisters(c, {
        tenantId: binding.tenantId, companyId: binding.companyId, licenseId: initial.license_id,
      }, claims.cash_register_capacity.allocations);

      // The license lock serializes attempts, including concurrent retries
      // with a new DeviceProof after the original response was lost.
      const lookup = [binding.deviceId, binding.credentialId, binding.tenantId, binding.companyId,
        binding.installationId, request.payloadChecksum];
      const existing = (await c.query(
        `SELECT id,occurred_at FROM identity.device_authentication_events
          WHERE device_id=$1 AND credential_id=$2 AND tenant_id=$3 AND company_id=$4
            AND installation_id=$5 AND evidence_checksum=$6 AND result='ACCEPTED'
            AND reason_code='LICENSE_CAPACITY_ACCEPTED_LOCALLY'
          ORDER BY occurred_at,id LIMIT 1`, lookup,
      )).rows[0];
      const receipt = existing ?? (await c.query(
        `INSERT INTO identity.device_authentication_events
          (id,device_id,credential_id,tenant_id,company_id,installation_id,result,reason_code,correlation_id,occurred_at,evidence_checksum)
          VALUES($7,$1,$2,$3,$4,$5,'ACCEPTED','LICENSE_CAPACITY_ACCEPTED_LOCALLY',$8,clock_timestamp(),$6)
          RETURNING id,occurred_at`, [...lookup, uuidV7(), input.correlationId],
      )).rows[0];
      return LicenseLocalAcceptanceReceiptSchema.parse({
        ...request, receiptId: receipt.id, acknowledgedAt: (receipt.occurred_at as Date).toISOString(),
      });
    });
  }

  async commercialOrderActivationStatus(idempotencyKey: string | undefined, input: unknown) {
    if (this.signer.environment !== "PREPRODUCTION") throw Error("COMMERCIAL_ACTIVATION_PREPRODUCTION_REQUIRED");
    const request = CommercialOrderActivationStatusRequestSchema.parse(input);
    if (idempotencyKey !== createHash("sha256").update(`provision:${request.orderId}`).digest("hex")) {
      throw Error("COMMERCIAL_ACTIVATION_ORDER_MISMATCH");
    }
    return this.transaction(async c => {
      const provision = (await c.query(`
        SELECT tenant_id,license_ids,payload->'paidOrder' AS paid_order
        FROM licensing.commercial_provisioning_receipts
        WHERE idempotency_key=$1 AND provisioning_id=$2 AND order_id=$3 AND fulfillment='ISSUED'`,
        [idempotencyKey,request.provisioningId,request.orderId])).rows[0];
      const paid = CommercialPaidOrderBindingSchema.safeParse(provision?.paid_order);
      if (!paid.success) throw Object.assign(Error("COMMERCIAL_ACTIVATION_ORDER_NOT_FOUND"), {status:404});
      await c.query("SELECT set_config('app.tenant_id',$1,true)",[provision.tenant_id]);
      const candidates = (await c.query(`
        SELECT DISTINCT ON (a.license_id) a.id,a.license_id,a.credential_id,
          a.canonical_payload,a.payload_checksum,e.id AS receipt_id
        FROM licensing.license_activations a
        JOIN identity.device_authentication_events e ON e.device_id=a.device_id AND e.credential_id=a.credential_id
          AND e.tenant_id=a.tenant_id AND e.company_id=a.company_id AND e.installation_id=a.installation_id
          AND e.evidence_checksum=encode(a.payload_checksum,'hex') AND e.result='ACCEPTED'
          AND e.reason_code='LICENSE_CAPACITY_ACCEPTED_LOCALLY'
        WHERE a.license_id=ANY($1::uuid[]) AND a.tenant_id=$2 AND a.company_id=$3
          AND a.activation_status='ACTIVE' AND a.signing_key_id=$4
        ORDER BY a.license_id,a.license_version DESC,e.occurred_at,e.id`,
        [provision.license_ids,provision.tenant_id,paid.data.companyId,this.signer.keyId])).rows;
      const receipts = [];
      for (const candidate of candidates) {
        // Lock and revalidate the live scope after discovering a receipt.
        const source = await this.source(c,candidate.license_id,candidate.credential_id).catch(error => {
          if (error instanceof Error && ["LICENSE_PAID_CURRENT_BINDING_REQUIRED","LICENSE_TERM_EXPIRED"].includes(error.message)) return null;
          throw error;
        });
        if (!source) continue;
        const activation = (await c.query(`
          SELECT 1 FROM licensing.license_activations WHERE id=$1 AND activation_status='ACTIVE'
            AND payload_checksum=$2 FOR SHARE`,[candidate.id,candidate.payload_checksum])).rows[0];
        if (!activation) continue;
        const claims = LicenseCapacityClaimsSchema.parse(candidate.canonical_payload);
        const now = (source.server_now as Date).getTime();
        if (now < Date.parse(claims.not_before) || (claims.expires_at && now >= Date.parse(claims.expires_at))) continue;
        if (claims.cash_register_capacity.allocations.length !== 1) continue;
        const registersCurrent = await requireActiveBoundRegisters(c,{
          tenantId:source.tenant_id,companyId:source.company_id,licenseId:candidate.license_id,
        },claims.cash_register_capacity.allocations).then(() => true, error => {
          if (error instanceof Error && error.message === "LICENSE_ACTIVE_BOUND_REGISTER_REQUIRED") return false;
          throw error;
        });
        if (!registersCurrent) continue;
        receipts.push({licenseId:candidate.license_id,activationId:candidate.id,receiptId:candidate.receipt_id});
      }
      if (receipts.length) await this.trustedKey(c);
      return CommercialOrderActivationStatusResponseSchema.parse({...request,receipts});
    });
  }

  async assignmentContext(sessionId:string,input:unknown){
    UuidSchema.parse(sessionId);const request=LicenseAssignmentContextRequestSchema.parse(input);
    return this.transaction(async c=>{
      await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs);
      const license=(await c.query("SELECT tenant_id FROM licensing.licenses WHERE id=$1",[request.licenseId])).rows[0];
      if(!license)throw Error("LICENSE_NOT_FOUND");
      await c.query("SELECT set_config('app.tenant_id',$1,true)",[license.tenant_id]);
      const commercial=this.signer.environment === "PREPRODUCTION"
        ? await findPaidCommercialOrder(c,request.licenseId,this.policy) : null;
      const company=commercial?[commercial]:(await c.query(`SELECT co.id,co.trade_name FROM licensing.licenses l
        JOIN payments.payments p ON l.commercial_reference='SUBSCRIPTION_PAYMENT:'||p.id::text AND p.status='CONFIRMED'
        JOIN payments.payment_groups g ON g.id=p.payment_group_id AND g.collection_subject_type='SUBSCRIPTION_QUOTE'
        JOIN subscriptions.license_quotes q ON q.id=g.collection_subject_id AND q.tenant_id=l.tenant_id AND q.plan_id=l.plan_id
        JOIN organization.companies co ON co.id=q.company_id AND co.tenant_id=q.tenant_id AND co.status='ACTIVE'
        JOIN tenancy.tenants t ON t.id=co.tenant_id AND t.status='ACTIVE'
        WHERE l.id=$1 AND l.contract_status IN ('ACTIVE','PAST_DUE')`,[request.licenseId])).rows;
      if(company.length!==1)throw Error("LICENSE_PAID_CURRENT_BINDING_REQUIRED");
      const co=company[0]!;
      const branches=(await c.query(`SELECT id,name FROM organization.branches
        WHERE tenant_id=$1 AND company_id=$2 AND status='ACTIVE' ORDER BY id LIMIT 101`,[license.tenant_id,co.id])).rows;
      const credentials=(await c.query(`SELECT dc.credential_id,dc.device_id,dc.expires_at FROM identity.device_credentials dc
        JOIN identity.device_registry d ON d.device_id=dc.device_id AND d.installation_id=dc.installation_id
          AND d.tenant_id=dc.tenant_id AND d.company_id=dc.company_id AND d.device_key_id=dc.device_key_id AND d.trust_key_id=dc.trust_key_id
        WHERE dc.tenant_id=$1 AND dc.company_id=$2 AND dc.status='ACTIVE' AND d.status='ACTIVE'
          AND dc.key_purpose='DEVICE_TRUST' AND dc.issued_at<=clock_timestamp() AND dc.expires_at>clock_timestamp()
        ORDER BY dc.credential_id LIMIT 101`,[license.tenant_id,co.id])).rows;
      const result=LicenseAssignmentContextSchema.parse({licenseId:request.licenseId,company:{id:co.id,name:co.trade_name},
        branches:branches.slice(0,100).map(b=>({id:b.id,name:b.name})),branchesTruncated:branches.length>100,
        credentials:credentials.slice(0,100).map(d=>({id:d.credential_id,deviceId:d.device_id,expiresAt:(d.expires_at as Date).toISOString()})),credentialsTruncated:credentials.length>100});
      await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs);
      return result;
    });
  }
  async listActivations(sessionId:string,input:unknown){
    UuidSchema.parse(sessionId);const request=LicenseActivationPageRequestSchema.parse(input);
    return this.transaction(async c=>{
      await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs,"LICENSE_REVOKE");
      const rows=(await c.query(`SELECT id,license_id,company_id,device_id,activation_status,issued_at,revoked_at
        FROM licensing.license_activations WHERE ($1::uuid IS NULL OR id>$1::uuid) ORDER BY id LIMIT 51`,[request.after])).rows;
      const page=rows.slice(0,50);
      const result=LicenseActivationPageSchema.parse({activations:page.map(a=>({activationId:a.id,licenseId:a.license_id,
        companyId:a.company_id,deviceId:a.device_id,status:a.activation_status,
        issuedAt:a.issued_at===null?null:(a.issued_at as Date).toISOString(),revokedAt:a.revoked_at===null?null:(a.revoked_at as Date).toISOString()})),
        nextCursor:rows.length>50?page[49]!.id:null});
      await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs,"LICENSE_REVOKE");
      return result;
    });
  }
  async revoke(sessionId:string,activationId:string,correlationId:string){
    UuidSchema.parse(sessionId);UuidSchema.parse(activationId);UuidSchema.parse(correlationId);
    return this.transaction(async c=>{
      const actor=await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs,"LICENSE_REVOKE");
      const found=(await c.query("SELECT license_id FROM licensing.license_activations WHERE id=$1",[activationId])).rows[0];
      if(!found)throw Error("LICENSE_ACTIVATION_NOT_FOUND");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["license-capacity:"+found.license_id]);
      const l=(await c.query("SELECT current_version FROM licensing.licenses WHERE id=$1 FOR UPDATE",[found.license_id])).rows[0];
      const a=(await c.query("SELECT * FROM licensing.license_activations WHERE id=$1 FOR UPDATE",[activationId])).rows[0];
      if(a.activation_status==='REVOKED')return {status:"REVOKED",idempotent:true};
      if(a.activation_status!=='ACTIVE')throw Error("LICENSE_ACTIVE_ARTIFACT_REQUIRED");
      await this.trustedKey(c);const sequence=Number(l.current_version)+1;if(!Number.isSafeInteger(sequence))throw Error("LICENSE_VERSION_EXHAUSTED");
      const at=(await c.query("SELECT clock_timestamp() AS at")).rows[0].at as Date;
      const claims={profile:"CAMACHO_LICENSE_CAPACITY_REVOCATION_V1" as const,activation_id:a.id,license_id:a.license_id,tenant_id:a.tenant_id,company_id:a.company_id,
        installation_id:a.installation_id,device_id:a.device_id,credential_id:a.credential_id,revocation_sequence:sequence,issued_at:at.toISOString(),key_id:this.signer.keyId,reason_code:"ADMINISTRATIVE_REVOCATION"};
      const signature=sign(null,bytes(claims),this.signer.privateKey);SignedLicenseCapacityRevocationSchema.parse({claims,signature:signature.toString("base64url")});
      await c.query("INSERT INTO licensing.license_revocations(id,license_id,activation_id,sequence,canonical_payload,payload_checksum,signature,signing_key_id) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8)",
        [uuidV7(),a.license_id,a.id,sequence,bytes(claims).toString(),checksum(claims),signature,this.signer.keyId]);
      await c.query("UPDATE licensing.license_activations SET activation_status='REVOKED',revoked_at=$2 WHERE id=$1",[a.id,at]);
      await c.query("UPDATE licensing.licenses SET current_version=$2,version=version+1,updated_at=clock_timestamp() WHERE id=$1",[a.license_id,sequence]);
      await this.audit(c,"LICENSE_ACTIVATION_REVOKED",a.id,correlationId,claims,{user_id:actor.user_id,sessionId});
      await requireLicenseAdministrator(c,sessionId,this.limits.reauthenticationMs,"LICENSE_REVOKE");
      return {status:"REVOKED",idempotent:false};
    });
  }
}
