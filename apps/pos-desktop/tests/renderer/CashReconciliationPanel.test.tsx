// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CashReconciliationPanel } from "../../renderer/src/components/CashReconciliationPanel.js";

const service=vi.hoisted(()=>vi.fn());
vi.mock("../../renderer/src/pos-service.js",()=>({callCommercial:service}));
afterEach(()=>{cleanup();service.mockReset();});

it("only shows committed amounts from the dedicated reconciliation read",async()=>{
  service.mockResolvedValue({status:"SUCCEEDED",result:{
    outcome:"AVAILABLE",inventory_tracked_count:null,cash_open_shift_count:null,
    sales_completed_count:null,sales_completed_amount:null,sales_completed_today_count:null,sales_completed_today_amount:null,
    payments_confirmed_count:null,payments_confirmed_amount:null,payments_confirmed_cash_amount:null,
    payments_confirmed_transfer_amount:null,payments_confirmed_qr_amount:null,payments_pending_transfer_count:null,
    metrics_scope:"INSTALLATION_BRANCH",metrics_period_timezone:"America/Bogota",metrics_business_date:"2026-12-05",
    cash_reconciliations:[{shift_id:"018f0000-0000-7000-8000-000000000001",cash_register_code:"CAJA 1",
      closed_at:"2026-12-05T01:00:00.000Z",currency_code:"COP",expected_cash:"10000.000000",
      counted_amount:"9800.000000",difference_amount:"-200.000000"}],
  }});
  render(<CashReconciliationPanel/>);
  expect(await screen.findByText(/Faltante/)).toBeTruthy();
  expect(screen.getByRole("rowheader",{name:"CAJA 1"})).toBeTruthy();
  expect(service).toHaveBeenCalledWith("admin.metrics.get",{include_cash_reconciliations:true});
  expect(screen.queryByRole("button",{name:/Editar/})).toBeNull();
});

it("does not display stale or inferred numbers when the service rejects the read",async()=>{
  service.mockResolvedValue({status:"REJECTED",result_code:"UNAUTHORIZED",result:null});
  render(<CashReconciliationPanel/>);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});
