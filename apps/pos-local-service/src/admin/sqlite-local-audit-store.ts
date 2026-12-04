import type { LocalDatabase } from "@pos-platform/database-sqlite";
import type { IpcRequest } from "@pos-platform/contracts";
import type { SyncScope } from "../sync/durable-sync-store.js";

type AuditFilter = Extract<IpcRequest, { message_type: "audit.event.list" }>["payload"];

export class SqliteLocalAuditStore {
  constructor(private readonly database: LocalDatabase) {}

  list(scope: SyncScope, filter: AuditFilter) {
    return this.database.native.prepare(
      `SELECT sequence, actor_type, action_code, resource_type, reason_code, created_at FROM local_operation_audit
       WHERE tenant_id=@tenant AND company_id=@company AND branch_id=@branch AND device_id=@device
         AND (@action IS NULL OR action_code=@action) AND (@resource IS NULL OR resource_type=@resource)
         AND (@actor IS NULL OR actor_type=@actor) AND (@start IS NULL OR created_at>=@start) AND (@end IS NULL OR created_at<=@end)
         AND (instr(lower(action_code),lower(@query))>0 OR instr(lower(resource_type),lower(@query))>0)
       ORDER BY sequence DESC LIMIT @limit OFFSET @offset`,
    ).all({ tenant: scope.tenantId, company: scope.companyId, branch: scope.branchId, device: scope.deviceId,
      action: filter.action_code, resource: filter.resource_type, actor: filter.actor_type, start: filter.from, end: filter.to,
      query: filter.query, limit: filter.limit + 1, offset: filter.offset });
  }
}
