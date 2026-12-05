import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  formatCopMicros,
  formatCopPesos,
} from "../money-display.js";

const calculatorKeys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "00", "Borrar"] as const;

/** Local denomination counters only. Authoritative tender/change stay in the payments service. */
export const cashDenominations = [
  { value: 2000, kind: "billetes", label: "Billete de $2.000" },
  { value: 5000, kind: "billetes", label: "Billete de $5.000" },
  { value: 10000, kind: "billetes", label: "Billete de $10.000" },
  { value: 20000, kind: "billetes", label: "Billete de $20.000" },
  { value: 50000, kind: "billetes", label: "Billete de $50.000" },
  { value: 100000, kind: "billetes", label: "Billete de $100.000" },
  { value: 50, kind: "monedas", label: "Moneda de $50" },
  { value: 100, kind: "monedas", label: "Moneda de $100" },
  { value: 200, kind: "monedas", label: "Moneda de $200" },
  { value: 500, kind: "monedas", label: "Moneda de $500" },
  { value: 1000, kind: "monedas", label: "Moneda de $1.000" },
] as const;

export type CashDenominationKind = (typeof cashDenominations)[number]["kind"];
type CashDialogTab = CashDenominationKind | "calculadora";

export function computeCashReceipt(
  manualTendered: string,
  denominationCounts: Readonly<Record<number, number>>,
): {
  readonly selectedDenominationTotal: bigint;
  readonly receivedTotal: bigint;
  readonly tendered: string;
} {
  const selectedDenominationTotal = cashDenominations.reduce(
    (total, denomination) => total + BigInt(denomination.value) * BigInt(denominationCounts[denomination.value] ?? 0),
    0n,
  );
  const receivedTotal = BigInt(manualTendered || "0") + selectedDenominationTotal;
  const tendered = manualTendered !== "" || selectedDenominationTotal > 0n ? receivedTotal.toString() : "";
  return { selectedDenominationTotal, receivedTotal, tendered };
}

/**
 * Recovered from the uncommitted design-review session (transcript bc-6baa27a8).
 * Closing / Escape / backdrop never charges; only Confirmar registers the payment.
 */
export function CashPaymentDialog({
  open,
  busy,
  canRegister,
  payableAmountLabel,
  previewPayable,
  onClose,
  onConfirm,
  methods,
  alternative,
  summary,
  cashSettings,
  feedback,
}: {
  readonly open: boolean;
  readonly busy: boolean;
  readonly canRegister: boolean;
  readonly payableAmountLabel: string;
  readonly previewPayable: bigint | null;
  readonly onClose: () => void;
  readonly onConfirm: (tendered: string) => void;
  readonly methods?: ReactNode;
  readonly alternative?: ReactNode;
  readonly summary?: ReactNode;
  readonly cashSettings?: ReactNode;
  readonly feedback?: ReactNode;
}): React.JSX.Element | null {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [tab, setTab] = useState<CashDialogTab>("billetes");
  const [manualTendered, setManualTendered] = useState("");
  const [denominationCounts, setDenominationCounts] = useState<Record<number, number>>({});

  const { receivedTotal, tendered } = computeCashReceipt(manualTendered, denominationCounts);
  const previewDelta = receivedTotal > 0n && previewPayable !== null
    ? receivedTotal * 1_000_000n - previewPayable
    : null;
  const controlsDisabled = busy || !canRegister || confirming;
  const compact = methods !== undefined;
  const cashVisible = alternative === undefined;

  useEffect(() => {
    if (!open) {
      setConfirming(false);
      return;
    }
    previouslyFocused.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTab("billetes");
    setManualTendered("");
    setDenominationCounts({});
    setConfirming(false);
    const frame = window.requestAnimationFrame(() => {
      closeRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      previouslyFocused.current?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!busy) setConfirming(false);
  }, [busy]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || dialogRef.current === null) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      )).filter(element => {
        const details = element.closest("details:not([open])");
        return !element.closest("[hidden]") && (!details || element.tagName === "SUMMARY");
      });
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const appendTendered = (key: string): void => {
    if (key === "Borrar") {
      setManualTendered("");
      setDenominationCounts({});
      return;
    }
    setManualTendered((current) => {
      const value = `${current}${key}`.replace(/^0+(?=\d)/, "");
      return value.length <= 12 ? value : current;
    });
  };

  const changeDenominationCount = (value: number, direction: 1 | -1): void => {
    setDenominationCounts((counts) => {
      const current = counts[value] ?? 0;
      const updated = Math.max(0, Math.min(99, current + direction));
      return { ...counts, [value]: updated };
    });
  };

  const confirmPayment = (): void => {
    if (busy || !canRegister || confirming) return;
    setConfirming(true);
    onConfirm(tendered);
  };

  const renderDenominations = (kind: CashDenominationKind): React.JSX.Element => (
    <div className="pos-denomination-section" key={kind}>
      <div className="pos-denomination-grid" data-testid={`denominations-${kind}`}>
        {cashDenominations.filter((item) => item.kind === kind).map((denomination) => (
          <div className="pos-denomination-item" key={denomination.value}>
            <button
              type="button"
              className="pos-denomination-add"
              data-testid={`denomination-add-${denomination.value}`}
              aria-label={`Añadir ${denomination.label.toLowerCase()}`}
              onClick={() => changeDenominationCount(denomination.value, 1)}
              disabled={controlsDisabled || (denominationCounts[denomination.value] ?? 0) >= 99}
            >
              <img
                src={`./payment-denominations/${kind}/${kind === "billetes" ? "billete" : "moneda"}_${denomination.value}_cop.png`}
                alt=""
                aria-hidden="true"
                onError={(event) => { event.currentTarget.hidden = true; }}
              />
              <span>{formatCopPesos(BigInt(denomination.value))}</span>
            </button>
            <div className="pos-denomination-quantity">
              <span data-testid={`denomination-count-${denomination.value}`}>× {denominationCounts[denomination.value] ?? 0}</span>
              <button
                type="button"
                aria-label={`Quitar ${denomination.label.toLowerCase()}`}
                data-testid={`denomination-remove-${denomination.value}`}
                onClick={() => changeDenominationCount(denomination.value, -1)}
                disabled={controlsDisabled || (denominationCounts[denomination.value] ?? 0) === 0}
              >
                −
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  const manualInput = (
    <label>
              Efectivo recibido (COP)
              <input
                aria-label="Efectivo recibido (COP)"
                inputMode="numeric"
                value={manualTendered}
                onChange={(event) => {
                  const value = event.target.value;
                  if (/^\d{0,12}$/.test(value)) setManualTendered(value.replace(/^0+(?=\d)/, ""));
                }}
                disabled={controlsDisabled}
                placeholder="0"
              />
            </label>
  );
  const cashTools = (<>
        <div className="pos-cash-dialog-tabs" role="tablist" aria-label="Contador de efectivo">
          {([
            ["billetes", "Billetes"],
            ["monedas", "Monedas"],
            ["calculadora", "Calculadora"],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`cash-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`cash-panel-${id}`}
              data-testid={`cash-tab-${id}`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="pos-cash-dialog-body">
          <div
            id="cash-panel-billetes"
            role="tabpanel"
            aria-labelledby="cash-tab-billetes"
            hidden={tab !== "billetes"}
            data-testid="cash-panel-billetes"
          >
            <p>Selecciona cada billete recibido. El número indica cuántas unidades llevas.</p>
            {renderDenominations("billetes")}
          </div>
          <div
            id="cash-panel-monedas"
            role="tabpanel"
            aria-labelledby="cash-tab-monedas"
            hidden={tab !== "monedas"}
            data-testid="cash-panel-monedas"
          >
            <p>Selecciona cada moneda recibida. El número indica cuántas unidades llevas.</p>
            {renderDenominations("monedas")}
          </div>
          <div
            id="cash-panel-calculadora"
            role="tabpanel"
            aria-labelledby="cash-tab-calculadora"
            hidden={tab !== "calculadora"}
            data-testid="cash-panel-calculadora"
          >
            {!compact && manualInput}
            <p className="pos-cash-keypad-label">Importe adicional o ingreso manual (COP)</p>
            <div className="pos-calculator-grid" aria-label="Teclado numérico de efectivo">
              {calculatorKeys.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => { appendTendered(key); }}
                  disabled={controlsDisabled}
                >
                  {key}
                </button>
              ))}
            </div>
          </div>
        </div>

  </>);

  return (
    <div className="pos-cash-dialog-root" data-testid="cash-payment-dialog-root">
      <button
        type="button"
        className="pos-cash-dialog-backdrop"
        aria-label={compact ? "Volver al carrito" : "Cerrar cobro en efectivo sin cobrar"}
        tabIndex={-1}
        data-testid="cash-payment-dialog-backdrop"
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        className="pos-cash-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-testid="cash-payment-dialog"
      >
        <header className="pos-cash-dialog-header">
          <div>
            <h2 id={titleId}>{compact ? "Cobrar venta" : "Cobro en efectivo"}</h2>
            <p id={descriptionId}>
              {compact ? "Elige cómo recibe el pago. Volver al carrito no registra ningún cobro." : "Cuenta billetes, monedas o escribe el importe. Cerrar no registra el pago; sólo confirma el cobro."}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="pos-cash-dialog-close"
            data-testid="close-cash-payment-dialog"
            aria-label={compact ? "Volver al carrito" : "Cerrar sin cobrar"}
            onClick={onClose}
          >
            {compact ? "Volver" : "Cerrar"}
          </button>
        </header>

        {summary}
        {methods}
        {cashVisible ? <>
        {cashSettings}
        {compact && <div className="pos-checkout-tender">{manualInput}</div>}
        <div className="pos-cash-dialog-totals" aria-live="polite">
          <div>
            <span>A cobrar en este pago</span>
            <strong data-testid="cash-dialog-payable">
              {previewPayable !== null ? formatCopMicros(previewPayable) : payableAmountLabel}
            </strong>
          </div>
          <div>
            <span>Dinero recibido</span>
            <strong data-testid="tendered-display">{compact && tendered === "" ? "Importe exacto" : formatCopPesos(receivedTotal)}</strong>
          </div>
          {previewDelta !== null && (
            <div
              data-testid="cash-change-estimate"
              role="status"
              data-coverage={previewDelta >= 0n ? "change" : "shortage"}
            >
              <span>{previewDelta >= 0n ? "Cambio estimado" : "Falta para cubrir"}</span>
              <strong>{formatCopMicros(previewDelta >= 0n ? previewDelta : -previewDelta)}</strong>
            </div>
          )}
        </div>

        {compact ? <details className="pos-checkout-extras"><summary>Contador de billetes, monedas y calculadora</summary>{cashTools}</details> : cashTools}

        <footer className="pos-cash-dialog-footer">
          <p className="pos-payment-note">
            La selección sólo cuenta efectivo. El cambio definitivo lo calcula el servicio al confirmar el cobro; no se registra un pago por tocar una denominación ni al cerrar.
          </p>
          <div className="pos-cash-dialog-actions">
            <button type="button" data-testid="cancel-cash-payment-dialog" onClick={onClose}>
              {compact ? "Volver al carrito" : "Cancelar"}
            </button>
            <button
              type="button"
              className="pos-primary-action"
              data-testid="confirm-cash-payment-button"
              disabled={controlsDisabled}
              onClick={confirmPayment}
            >
              {compact ? "Confirmar cobro" : "Confirmar cobro en efectivo"}
            </button>
          </div>
        </footer>
        </> : alternative}
        {feedback}
      </div>
    </div>
  );
}
