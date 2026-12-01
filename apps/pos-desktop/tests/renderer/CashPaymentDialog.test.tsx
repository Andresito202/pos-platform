// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CashPaymentDialog, computeCashReceipt, cashDenominations } from "../../renderer/src/components/CashPaymentDialog.js";

describe("CashPaymentDialog", () => {
  it("covers COP bill and coin denominations used at the register", () => {
    expect(cashDenominations.map((item) => item.value)).toEqual([
      2000, 5000, 10000, 20000, 50000, 100000, 50, 100, 200, 500, 1000,
    ]);
  });

  it("folds manual entry and denomination counts into one tender string", () => {
    expect(computeCashReceipt("1000", { 5000: 1, 100: 2 })).toEqual({
      selectedDenominationTotal: 5200n,
      receivedTotal: 6200n,
      tendered: "6200",
    });
    expect(computeCashReceipt("", {})).toEqual({
      selectedDenominationTotal: 0n,
      receivedTotal: 0n,
      tendered: "",
    });
  });

  it("blocks a second confirm while the first charge is in flight", () => {
    const onConfirm = vi.fn();
    render(
      <CashPaymentDialog
        open
        busy={false}
        canRegister
        payableAmountLabel="3500.000000"
        previewPayable={3_500_000_000n}
        onClose={() => undefined}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(screen.getByTestId("confirm-cash-payment-button"));
    fireEvent.click(screen.getByTestId("confirm-cash-payment-button"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("confirm-cash-payment-button").hasAttribute("disabled")).toBe(true);
  });
});
