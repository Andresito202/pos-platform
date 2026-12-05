import { CashShiftReconciliationSchema } from "@pos-platform/contracts";
import type { LocalDatabase } from "@pos-platform/database-sqlite";
import { bigIntToScale6, scale6ToBigInt } from "../money.js";
import type { SyncScope } from "../sync/durable-sync-store.js";

export type PaymentsAggregate = {
  readonly confirmed_count: number;
  readonly confirmed_amount: string;
  readonly confirmed_cash_amount: string;
  readonly confirmed_transfer_amount: string;
  readonly confirmed_qr_amount: string;
  readonly pending_transfer_count: number;
};

/**
 * Aggregates from the local SQLite writer for this installation.
 *
 * Evidence: sales/payments rows carry `installation_id`; no inbox path currently
 * imports foreign installations' commercial facts into this DB. Queries still
 * filter by `installation_id` so INSTALLATION_BRANCH cannot silently include
 * restored or foreign rows. `cash_shift` has no installation column — bound by
 * `origin_device_id`. `inventory_stock` is a branch projection without
 * installation ownership (counted for the authorized branch in this local DB).
 */
export class SqliteAdminMetricsStore {
  constructor(private readonly database: LocalDatabase) {}

  readSales(
    scope: SyncScope,
    options: { readonly businessDate?: string } = {},
  ): { readonly count: number; readonly amount: string } {
    const rows = options.businessDate === undefined
      ? this.database.native.prepare(
        `SELECT fiscal_total_amount
         FROM sales_sales
         WHERE tenant_id=? AND company_id=? AND branch_id=?
           AND installation_id=? AND status='COMPLETED'`,
      ).iterate(
        scope.tenantId, scope.companyId, scope.branchId, scope.installationId,
      ) as IterableIterator<{ fiscal_total_amount: string }>
      : this.database.native.prepare(
        `SELECT fiscal_total_amount
         FROM sales_sales
         WHERE tenant_id=? AND company_id=? AND branch_id=?
           AND installation_id=? AND status='COMPLETED'
           AND business_date=?`,
      ).iterate(
        scope.tenantId, scope.companyId, scope.branchId, scope.installationId,
        options.businessDate,
      ) as IterableIterator<{ fiscal_total_amount: string }>;

    let count = 0;
    let amountUnits = 0n;
    for (const row of rows) {
      count += 1;
      amountUnits += scale6ToBigInt(row.fiscal_total_amount);
    }
    return { count, amount: bigIntToScale6(amountUnits) };
  }

  readInventory(scope: SyncScope): number {
    const row = this.database.native.prepare(
      `SELECT count(*) AS count
       FROM inventory_stock
       WHERE tenant_id=? AND company_id=? AND branch_id=?`,
    ).get(scope.tenantId, scope.companyId, scope.branchId) as { count: number };
    return row.count;
  }

  readCash(scope: SyncScope): number {
    const row = this.database.native.prepare(
      `SELECT count(*) AS count
       FROM cash_shift
       WHERE tenant_id=? AND company_id=? AND branch_id=?
         AND origin_device_id=? AND status IN ('OPEN','CLOSING')`,
    ).get(
      scope.tenantId, scope.companyId, scope.branchId, scope.deviceId,
    ) as { count: number };
    return row.count;
  }

  /** Read the exact amounts committed with the close; never reconstruct from
   * later movements. The scope is the authenticated installation, not input. */
  readCashReconciliations(scope: SyncScope) {
    const rows=this.database.native.prepare(`
      SELECT s.id AS shift_id,r.code AS cash_register_code,s.closed_at,s.currency_code,a.details_json
      FROM local_operation_audit a JOIN cash_shift s ON s.id=a.resource_id AND s.tenant_id=a.tenant_id
        AND s.company_id=a.company_id AND s.branch_id=a.branch_id AND s.origin_device_id=a.device_id
        AND s.closed_by_actor_id=a.actor_id AND s.closed_at=a.created_at
      JOIN cash_register r ON r.id=s.cash_register_id AND r.tenant_id=s.tenant_id AND r.company_id=s.company_id AND r.branch_id=s.branch_id
      WHERE a.tenant_id=? AND a.company_id=? AND a.branch_id=? AND a.device_id=?
        AND a.action_code='CASH_SHIFT_CLOSED' AND a.resource_type='CASH_SHIFT' AND a.actor_type='USER' AND s.status='CLOSED'
      ORDER BY a.sequence DESC LIMIT 25`).all(scope.tenantId,scope.companyId,scope.branchId,scope.deviceId) as Array<Record<string,unknown>>;
    return rows.map(({details_json,...row})=>{
      const values=JSON.parse(String(details_json)) as Record<string,unknown>;
      if(values.shift_id!==row.shift_id)throw Error("CASH_RECONCILIATION_EVIDENCE_INVALID");
      const result=CashShiftReconciliationSchema.parse({...row,expected_cash:values.expected_cash,
        counted_amount:values.counted_amount,difference_amount:values.difference_amount});
      if(scale6ToBigInt(result.counted_amount)-scale6ToBigInt(result.expected_cash)!==scale6ToBigInt(result.difference_amount))
        throw Error("CASH_RECONCILIATION_EVIDENCE_INVALID");
      return result;
    });
  }

  /**
   * Collected money = CONFIRMED payments only. CREATED/PENDING/CANCELLED/FAILED/
   * PARTIALLY_CONFIRMED transfers are never summed into confirmed amounts.
   * Method totals use `confirmed_amount` (scale-6 text → bigint).
   */
  readPayments(scope: SyncScope): PaymentsAggregate {
    const confirmed = this.database.native.prepare(
      `SELECT payment_method, confirmed_amount
       FROM payments_payments
       WHERE tenant_id=? AND company_id=? AND branch_id=?
         AND installation_id=? AND status='CONFIRMED'`,
    ).iterate(
      scope.tenantId, scope.companyId, scope.branchId, scope.installationId,
    ) as IterableIterator<{
      payment_method: string;
      confirmed_amount: string;
    }>;

    let confirmedCount = 0;
    let total = 0n;
    let cash = 0n;
    let transfer = 0n;
    let qr = 0n;
    for (const row of confirmed) {
      confirmedCount += 1;
      const amount = scale6ToBigInt(row.confirmed_amount);
      total += amount;
      if (row.payment_method === "CASH") cash += amount;
      else if (row.payment_method === "TRANSFER") transfer += amount;
      else if (row.payment_method === "QR") qr += amount;
    }

    const pending = this.database.native.prepare(
      `SELECT count(*) AS count
       FROM payments_payments
       WHERE tenant_id=? AND company_id=? AND branch_id=?
         AND installation_id=?
         AND payment_method='TRANSFER'
         AND status IN ('CREATED','PENDING','REVIEW_REQUIRED')`,
    ).get(
      scope.tenantId, scope.companyId, scope.branchId, scope.installationId,
    ) as { count: number };

    return {
      confirmed_count: confirmedCount,
      confirmed_amount: bigIntToScale6(total),
      confirmed_cash_amount: bigIntToScale6(cash),
      confirmed_transfer_amount: bigIntToScale6(transfer),
      confirmed_qr_amount: bigIntToScale6(qr),
      pending_transfer_count: pending.count,
    };
  }
}
