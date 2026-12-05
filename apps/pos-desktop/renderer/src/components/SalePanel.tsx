import { CanonicalPermission } from "@pos-platform/contracts";
import { ProductAvatar } from "./ProductAvatar.js";
import { CashPaymentDialog } from "./CashPaymentDialog.js";
import { useCustomerDirectory } from "../hooks/useCustomerDirectory.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { presentCatalogAvailability } from "../catalog-availability-display.js";
import { formatCopMicros, formatScale6Display, parseCopMicros, remainingPayableScale6 } from "../money-display.js";
import { toScale6 } from "../scale6.js";
import { useCommercialSale } from "../hooks/useCommercialSale.js";

/**
 * La primera superficie comercial alcanzable: abrir caja, buscar por código de
 * barras, armar la venta, crearla y cobrarla en efectivo.
 *
 * Funcional antes que bonita. Lo que no puede fallar es la semántica: el total
 * mostrado es el que emitió el servicio, y la confirmación sonora la decide
 * `shouldPlayChime`, no esta vista.
 *
 * El contador de billetes/monedas vive en `CashPaymentDialog`: Efectivo sólo
 * abre el diálogo; cerrarlo no registra pago.
 */

type CheckoutMethod = "cash" | "transfer" | "factus";

export function SalePanel({ permissions }: { permissions?: ReadonlySet<string> } = {}): React.JSX.Element {
  const canReadCatalog = permissions?.has(CanonicalPermission.CATALOG_PRODUCT_READ) === true;
  const canReadCustomers = permissions?.has(CanonicalPermission.CUSTOMERS_CUSTOMER_READ) === true;
  const canRefreshTransfer = permissions === undefined ||
    (permissions.has(CanonicalPermission.PAYMENTS_PAYMENT_READ) && permissions.has(CanonicalPermission.SALES_RECEIPT_READ));
  const canReportTransfer = permissions === undefined ||
    (permissions.has(CanonicalPermission.PAYMENTS_TRANSFER_REPORT) && permissions.has(CanonicalPermission.PAYMENTS_PAYMENT_READ));
  const canConfirmTransfer = permissions === undefined || permissions.has(CanonicalPermission.PAYMENTS_TRANSFER_CONFIRM);
  const canCreateSale = permissions === undefined || permissions.has(CanonicalPermission.SALES_SALE_CREATE);
  const sale = useCommercialSale({ canReadCatalog });
  const currentCatalogMedia = useMemo(() => new Map(
    sale.catalogItems.map(item => [item.presentation_id, item.media_id ?? null] as const),
  ), [sale.catalogItems]);
  const customers = useCustomerDirectory();
  const [catalogQuery, setCatalogQuery] = useState("");
  const [tileQuantity, setTileQuantity] = useState("1");
  const [customerDocument, setCustomerDocument] = useState("");
  const [customerNumber, setCustomerNumber] = useState("");
  const [registerId, setRegisterId] = useState("");
  const [opening, setOpening] = useState("0.000000");
  const [barcode, setBarcode] = useState("");
  const [quantity, setQuantity] = useState("1.000000");
  const [counted, setCounted] = useState("");
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [method, setMethod] = useState<CheckoutMethod>("cash");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [transferAmount, setTransferAmount] = useState("");
  const [transferProvider, setTransferProvider] = useState("");
  const [transferReference, setTransferReference] = useState("");
  const transferCompleted = sale.transferReceiptAmount !== null || sale.transferConfirmation?.sale_completed === true;
  const completed = sale.payment?.sale_completed === true || transferCompleted || sale.factusPayConfirmation?.sale_completed === true;
  const canRegisterCash = permissions === undefined || permissions.has(CanonicalPermission.PAYMENTS_PAYMENT_REGISTER);
  const confirmedCoverage = [sale.payment?.confirmed_coverage, sale.transferCoverage, sale.factusPayConfirmation?.confirmed_coverage]
    .reduce<string | null>((max, value) => {
      if (value == null) return max;
      const parsed = parseCopMicros(value);
      return parsed !== null && parsed > (max === null ? 0n : (parseCopMicros(max) ?? 0n)) ? value : max;
    }, null);
  const remainingAmount = sale.sale === null ? null : remainingPayableScale6(sale.sale.payableAmount, confirmedCoverage);
  const reportedTransferAmount = transferAmount.trim() ? toScale6(transferAmount) : remainingAmount;
  const exceedsTransferBalance = (parseCopMicros(reportedTransferAmount ?? "") ?? 0n) >
    (parseCopMicros(remainingAmount ?? "") ?? 0n);
  const hasConfirmedCoverage = (parseCopMicros(confirmedCoverage ?? "") ?? 0n) > 0n;
  const unsettledFactus = sale.factusPay?.status === "CREATED";
  const transferInputsLocked = sale.busy || sale.unresolved || completed || sale.transfer?.status === "CREATED";
  useEffect(() => {
    setTransferAmount("");
    setTransferProvider("");
    setTransferReference("");
  }, [sale.sale?.saleId, sale.transfer?.paymentId]);
  useEffect(() => {
    if (confirmedCoverage !== null && remainingAmount !== null && !completed) setPaymentAmount(remainingAmount);
  }, [confirmedCoverage, remainingAmount, completed]);
  const closeCheckout = useCallback(() => {
    if (!sale.busy) setCheckoutOpen(false);
  }, [sale.busy]);
  const availableMethod = method === "cash" && !canRegisterCash ? "transfer" : method;
  const showingCheckout = checkoutOpen && sale.sale !== null && !completed;
  function startCheckout() {
    if (sale.busy || sale.unresolved || completed) return;
    if (!sale.sale) {
      if (!canCreateSale || sale.lines.length === 0) return;
      setMethod(canRegisterCash ? "cash" : "transfer");
      void sale.createSale();
    }
    setCheckoutOpen(true);
  }
  const previewSource = paymentAmount.trim() !== "" ? (toScale6(paymentAmount) ?? paymentAmount) : (remainingAmount ?? sale.sale?.payableAmount ?? "");
  const previewPayable = parseCopMicros(previewSource);

  const transferStatus = <>
      {!completed && sale.transfer !== null && (
        <div className="pos-result-pending" data-testid="transfer-registered">
          Transferencia registrada · pago{" "}
          <span data-testid="transfer-payment-id">{sale.transfer.paymentId}</span>
          {" · estado "}
          <span data-testid="transfer-status">{sale.transfer.status}</span>
          {" · reportado "}
          <span data-testid="transfer-expected-amount">{sale.transfer.expectedAmount}</span>
          {/* Registrada NO es cobrada: mientras nadie atestigüe, la venta sigue
              sin completarse y no suena nada. */}
          {sale.transfer.status === "CREATED" && <div data-testid="transfer-pending">Pago pendiente de aprobación manual</div>}
          {sale.transfer.status === "CONFIRMED" && <div>Aprobación manual registrada</div>}
          {canRefreshTransfer && !completed && (sale.transfer.status === "CREATED" || sale.transfer.status === "CONFIRMED") && (
            <button type="button" onClick={() => { void sale.refreshTransfer(); }} disabled={sale.busy || sale.unresolved}>
              Actualizar estado de la transferencia
            </button>
          )}
          {canConfirmTransfer && <button
            data-testid="confirm-transfer-button"
            onClick={() => { void sale.confirmTransfer(); }}
            disabled={sale.busy || sale.unresolved || sale.transfer.status !== "CREATED"}
          >
            Aprobar transferencia manualmente
          </button>}
        </div>
      )}

      {transferCompleted ? (
        <div className="pos-result-success" data-testid="transfer-sale-completed">
          Venta cobrada por transferencia · cobertura{" "}
          <span data-testid="transfer-confirmed-coverage">
            {sale.transferReceiptAmount ?? sale.transferConfirmation?.confirmed_coverage}
          </span>
        </div>
      ) : !completed && (sale.transferConfirmation !== null || sale.transfer?.status === "CONFIRMED") ? (
        <div className="pos-result-pending" data-testid="transfer-partial">Pago parcial aprobado manualmente · queda saldo pendiente</div>
      ) : null}

  </>;
  const factusStatus = <>
      {!completed && sale.factusPay !== null && (
        <div className="pos-result-pending" data-testid="factus-pay-registered">
          FACTUS Pay · pago{" "}
          <span data-testid="factus-pay-payment-id">{sale.factusPay.paymentId}</span>
          {" · ref "}
          <span data-testid="factus-pay-reference">{sale.factusPay.referenceCode}</span>
          {" · importe "}
          <span data-testid="factus-pay-amount">{sale.factusPay.expectedAmount}</span>
          {sale.factusPay.providerStatus !== null && (
            <>
              {" · proveedor "}
              <span data-testid="factus-pay-provider-status">{sale.factusPay.providerStatus}</span>
            </>
          )}
          <div data-testid="factus-pay-pending">Pendiente de verificación con el proveedor</div>
          {sale.factusPay.qr !== null && (
            <img
              data-testid="factus-pay-qr"
              src={sale.factusPay.qr}
              alt="Código QR FACTUS Pay"
              width={240}
              height={240}
            />
          )}
          <button
            data-testid="factus-pay-verify-button"
            onClick={() => { void sale.verifyFactusPay(); }}
            disabled={sale.busy}
          >
            Verificar FACTUS Pay
          </button>
        </div>
      )}

      {sale.factusPayConfirmation !== null && (
        sale.factusPayConfirmation.sale_completed ? (
          <div className="pos-result-success" data-testid="factus-pay-sale-completed">
            Venta cobrada por FACTUS Pay · cobertura{" "}
            <span data-testid="factus-pay-confirmed-coverage">
              {sale.factusPayConfirmation.confirmed_coverage}
            </span>
          </div>
        ) : (
          <div className="pos-result-pending" data-testid="factus-pay-partial">
            FACTUS Pay {sale.factusPayConfirmation.outcome} · la venta aún no está cobrada
          </div>
        )
      )}

  </>;
  const operationFeedback = <>
      {sale.unresolved && <div role="alert">Hay una operación pendiente de respuesta.
        <button type="button" data-testid="retry-pending-operation" disabled={sale.busy} onClick={() => { void sale.retryPending(); }}>Reintentar operación pendiente</button>
      </div>}
      {sale.error !== null && (
        <div data-testid="sale-error">
          {sale.error === "INSUFFICIENT_STOCK"
            ? "No se pudo completar el cobro: el inventario ya no es elegible (p. ej. lote vencido). El pago no se registró."
            : sale.error === "DUPLICATE_TRANSFER_REFERENCE"
              ? "Esta referencia ya fue registrada para el canal indicado."
              : sale.error === "OVERPAYMENT_NOT_ALLOWED"
                ? "El pago supera el saldo vigente. Actualiza el estado antes de confirmar."
                : sale.error === "TRANSFER_COVERAGE_UNAVAILABLE"
                  ? "Falta comprobar el saldo vigente. Reintenta antes de reportar otro pago."
                  : sale.error}
          {sale.error === "INSUFFICIENT_STOCK" && sale.sale !== null && (
            <button
              type="button"
              data-testid="cancel-blocked-sale-button"
              disabled={sale.busy || sale.unresolved}
              onClick={() => { void sale.cancelSale(); }}
            >
              Cancelar venta y liberar reserva
            </button>
          )}
        </div>
      )}
  </>;

  return (
    <section data-testid="sale-panel">
      <h2>Caja</h2>
      {sale.shift === null ? (
        <div className="pos-shift-card" data-testid="shift-closed">
          <div className="pos-shift-intro">
            <h3>Abrir turno de caja</h3>
            <p>Identifica la caja e indica la base inicial antes de vender.</p>
          </div>
          <label>ID de la caja
            <input
              data-testid="cash-register-input"
              value={registerId}
              onChange={(e) => { setRegisterId(e.target.value); }}
              placeholder="ID de la caja"
              disabled={sale.busy}
            />
          </label>
          <label>Base inicial
            <input
              data-testid="opening-amount-input"
              value={opening}
              onChange={(e) => { setOpening(e.target.value); }}
              placeholder="Base inicial"
              disabled={sale.busy}
            />
          </label>
          <button
            data-testid="open-shift-button"
            onClick={() => { void sale.openShift(registerId.trim(), opening.trim()); }}
            disabled={sale.busy || registerId.trim() === ""}
          >
            Abrir turno
          </button>
        </div>
      ) : (
        <div className="pos-shift-card" data-testid="shift-open">
          <div className="pos-shift-intro">
            <h3>Turno abierto</h3>
            <p>Caja <span data-testid="shift-register">{sale.shift.cashRegisterId}</span></p>
          </div>
          {/* Cerrar el turno es lo que permite abrir el siguiente: `DEC-012`
              §25.2 admite un único turno OPEN o CLOSING por caja, así que sin
              cierre la caja queda inservible al día siguiente. */}
          <label>Efectivo contado
            <input
              data-testid="counted-amount-input"
              value={counted}
              onChange={(e) => { setCounted(e.target.value); }}
              placeholder="Efectivo contado"
              disabled={sale.busy}
            />
          </label>
          <button
            data-testid="close-shift-button"
            onClick={() => { void sale.closeShift(counted.trim()); }}
            disabled={sale.busy || counted.trim() === ""}
          >
            Cerrar turno
          </button>
        </div>
      )}

      <div className="pos-sale-layout">
      <section className="pos-sale-products" aria-label="Productos para venta">
      {canReadCatalog && <>
        <div className="pos-section-heading">
          <h2>Catálogo</h2>
          <p>Busca y agrega productos al carrito.</p>
        </div>
        <form className="pos-product-tools" onSubmit={event => {
          event.preventDefault();
          void sale.listCatalogItems(catalogQuery.trim());
        }}>
          <label>Buscar producto<input data-testid="catalog-search-input" maxLength={200} value={catalogQuery}
            onChange={event => setCatalogQuery(event.target.value)} placeholder="Nombre, código o barras" /></label>
          <button data-testid="catalog-search-button">Buscar</button>
        </form>
        <label className="pos-tile-quantity">Cantidad para agregar
          <input inputMode="decimal" value={tileQuantity}
            onChange={event => setTileQuantity(event.target.value)} />
        </label>
        {sale.catalogError !== null && <div role="alert" className="pos-product-empty">
          <p>No pudimos consultar el catálogo. Reintenta para verificar precios y existencias.</p>
          <p>Detalle: {sale.catalogError}</p>
          <button type="button" disabled={sale.catalogBusy} onClick={() => { void sale.retryCatalog(); }}>Reintentar catálogo</button>
        </div>}
        {sale.catalogBusy && <p role="status">Consultando catálogo…</p>}
        <div className="pos-touch-grid" data-testid="touch-product-grid" aria-busy={sale.catalogBusy}>
          {sale.catalogItems.map(item => {
            const availability = presentCatalogAvailability(item);
            const blocked = item.availability_state === "OUT_OF_STOCK"
              || item.availability_state === "RESTRICTED";
            return (
              <button
                type="button"
                className="pos-product-tile"
                data-testid={`catalog-product-${item.presentation_id}`}
                data-availability={availability.state}
                key={item.presentation_id}
                disabled={sale.busy || sale.unresolved || sale.sale !== null || sale.catalogError !== null || blocked}
                onClick={() => sale.addCatalogItem(item, tileQuantity.trim())}
              >
                <ProductAvatar item={item} />
                <strong className="pos-product-name-value">{item.name}</strong>
                <span className="pos-product-code">{item.code}</span>
                <span className="pos-product-presentation">
                  {item.presentation_name} · {item.unit_code}
                </span>
                <span className="pos-product-price">{formatScale6Display(item.price_amount)}</span>
                <span className="pos-product-stock" data-testid={`catalog-stock-${item.presentation_id}`}>
                  {availability.label}
                </span>
              </button>
            );
          })}
          {!sale.catalogBusy && sale.catalogError === null && sale.catalogItems.length === 0 && (
            <p className="pos-product-empty" role="status">Sin productos vendibles. Busca por nombre, código o barras.</p>
          )}
        </div>
        {sale.catalogHasMore && sale.catalogError === null && <button type="button" data-testid="catalog-load-more"
          disabled={sale.catalogBusy} onClick={() => { void sale.loadMoreCatalogItems(); }}>Cargar más productos</button>}
      </>}
      <div className="pos-barcode-lookup">
        <h3>Código de barras</h3>
        <div className="pos-barcode-lookup-row">
          <label>Escaneo o captura
            <input
              data-testid="barcode-input"
              value={barcode}
              onChange={(e) => { setBarcode(e.target.value); }}
              placeholder="Código de barras"
              disabled={sale.busy}
            />
          </label>
          <button
            data-testid="find-item-button"
            onClick={() => { void sale.findItem(barcode.trim()); }}
            disabled={sale.busy || barcode.trim() === ""}
          >
            Buscar
          </button>
        </div>
        {sale.foundItem !== null && (
          <div className="pos-found-item" data-testid="found-item">
            <p>
              <span data-testid="found-item-name">{sale.foundItem.name}</span>
              {" · "}
              <span data-testid="found-item-price">{sale.foundItem.price_amount ?? "sin precio"}</span>
              {sale.foundItem.availability_state !== null && (
                <>
                  {" · "}
                  <span data-testid="found-item-stock">
                    {presentCatalogAvailability({
                      availability_state: sale.foundItem.availability_state,
                      quantity_available: sale.foundItem.quantity_available,
                      unit_code: sale.foundItem.unit_code ?? "",
                    }).label}
                  </span>
                </>
              )}
            </p>
            <label>Cantidad
              <input
                data-testid="quantity-input"
                value={quantity}
                onChange={(e) => { setQuantity(e.target.value); }}
                disabled={sale.busy}
              />
            </label>
            <div className="pos-found-item-actions">
              {sale.shift !== null && sale.sale === null && (sale.foundItem.unit_code === "KGM" || sale.foundItem.unit_code === "GRM") && (
                <button type="button" data-testid="capture-weight-button" disabled={sale.busy || sale.foundItem.price_amount === null} onClick={() => { void sale.captureWeight(); }}>Pesar y agregar</button>
              )}
              <button
                data-testid="add-item-button"
                onClick={() => { sale.addFoundItem(quantity.trim()); }}
                disabled={sale.busy || sale.foundItem.price_amount === null}
              >
                Agregar
              </button>
            </div>
          </div>
        )}
      </div>

      </section>
      <section className="pos-sale-cart" aria-label="Carrito">
      <h2>Carrito de compras</h2>
      {sale.lines.length === 0 ? (
        <p className="pos-cart-empty">
          Selecciona un producto para agregarlo al carrito.
        </p>
      ) : (
      <div className="pos-cart-table-container">
        <table className="pos-cart-table" data-testid="cart">
          <thead>
            <tr>
              <th>Producto</th>
              <th>Unidad</th>
              <th>Cant.</th>
              <th>Precio</th>
              <th>Valor</th>
              <th aria-label="Acciones"></th>
            </tr>
          </thead>
          <tbody>
            {sale.lines.map((line, index) => (
              <tr key={`${line.presentationId}-${index}`} data-testid="cart-line">
                <td>
                  <span className="pos-cart-product">
                    {canReadCatalog && <ProductAvatar item={{
                      media_id: currentCatalogMedia.has(line.presentationId)
                        ? currentCatalogMedia.get(line.presentationId) ?? null
                        : line.mediaId ?? null,
                    }} />}
                    <strong className="pos-cart-line-name">{line.name}</strong>
                  </span>
                </td>
                <td className="pos-cart-line-unit">{line.presentationName}</td>
                <td className="pos-cart-quantity">
                  <div className="pos-quantity-controls">
                    <button type="button"
                      aria-label={`Disminuir ${line.name}`}
                      disabled={sale.busy || sale.unresolved || sale.sale !== null ||
                        (parseCopMicros(line.quantity) ?? 0n) <= 1000000n}
                      onClick={() => {
                        const value = (parseCopMicros(line.quantity) ?? 0n) - 1000000n;
                        sale.updateLineQuantity(index, `${value / 1000000n}.${(value % 1000000n).toString().padStart(6, "0")}`);
                      }}>−</button>
                    <input
                      key={line.quantity}
                      aria-label={`Cantidad de ${line.name}`}
                      inputMode="decimal"
                      defaultValue={line.quantity.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")}
                      disabled={sale.busy || sale.unresolved || sale.sale !== null}
                      onKeyDown={event => {
                        if (event.key === "Enter") event.currentTarget.blur();
                      }}
                      onBlur={event => {
                        const value = event.currentTarget.value;
                        const parsed = parseCopMicros(value);
                        if (parsed === null || parsed <= 0n) {
                          event.currentTarget.value = line.quantity;
                          return;
                        }
                        sale.updateLineQuantity(index, value);
                      }}
                    />
                    <button type="button"
                      aria-label={`Aumentar ${line.name}`}
                      disabled={sale.busy || sale.unresolved || sale.sale !== null}
                      onClick={() => {
                        const value = (parseCopMicros(line.quantity) ?? 0n) + 1000000n;
                        sale.updateLineQuantity(index, `${value / 1000000n}.${(value % 1000000n).toString().padStart(6, "0")}`);
                      }}>+</button>
                  </div>
                </td>
                <td className="pos-cart-money">
                  {formatScale6Display(line.priceAmount)}
                </td>
                <td className="pos-cart-money">
                  <strong>
                    {formatCopMicros(
                      (parseCopMicros(line.quantity) ?? 0n) *
                      (parseCopMicros(line.priceAmount) ?? 0n) /
                      1000000n
                    )}
                  </strong>
                </td>
                <td>
                  {sale.sale === null && (
                    <button
                      type="button"
                      className="pos-cart-remove"
                      disabled={sale.busy || sale.unresolved}
                      aria-label={`Quitar ${line.name}`}
                      title="Eliminar producto"
                      onClick={() => sale.removeLine(index)}
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24"
                        fill="none" stroke="currentColor"
                        strokeWidth="1.8" strokeLinecap="round"
                        strokeLinejoin="round" aria-hidden="true">
                        <path d="M3 6h18M8 6V4h8v2M5 6l1 14h12l1-14M10 10v6M14 10v6"/>
                      </svg>
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
      <div className="pos-total" data-testid="cart-preview-total">
        <span>{sale.sale !== null ? "Total a pagar" : "Subtotal estimado (sin impuestos ni redondeo)"}</span>
        <strong>
          {sale.sale !== null
            ? formatScale6Display(sale.sale.payableAmount)
            : sale.lines.every(line => line.currencyCode === "COP" &&
                parseCopMicros(line.quantity) !== null &&
                parseCopMicros(line.priceAmount) !== null)
              ? formatCopMicros(sale.lines.reduce((total, line) =>
                  total + (parseCopMicros(line.quantity)! *
                    parseCopMicros(line.priceAmount)! / 1000000n), 0n))
              : "No disponible"}
        </strong>
      </div>
       <div className="pos-checkout-dock">
         {!completed && <button
           type="button"
           className="pos-checkout-action pos-primary-action"
           data-testid="create-sale-button"
           onClick={startCheckout}
           disabled={sale.busy || sale.unresolved
             || (sale.sale === null && (!canCreateSale || sale.lines.length === 0))}
         >
           {sale.busy && sale.sale === null && checkoutOpen ? "Validando venta…" : sale.sale === null ? "Cobrar" :
             hasConfirmedCoverage ? "Cobrar saldo" : "Retomar cobro"}
         </button>}
       </div>

      {canReadCustomers && <details>
        <summary>Vincular cliente</summary>
        <label>Tipo de documento<input value={customerDocument} onChange={event => setCustomerDocument(event.target.value)} /></label>
        <label>Número de identificación<input value={customerNumber} onChange={event => setCustomerNumber(event.target.value)} /></label>
        <button type="button" disabled={customers.busy || !customerDocument.trim() || !customerNumber.trim()}
          onClick={() => { void customers.find(customerDocument.trim(), customerNumber.trim()); }}>Buscar cliente</button>
        {customers.error && <p role="status">{customers.error}</p>}
        {customers.found?.customer_id && <button type="button" disabled={sale.busy || sale.unresolved || sale.sale !== null}
          onClick={() => sale.selectCustomer(customers.found?.customer_id ?? null)}>Vincular cliente encontrado</button>}
        {sale.customerId && <button type="button" disabled={sale.busy || sale.unresolved || sale.sale !== null}
          onClick={() => sale.selectCustomer(null)}>Quitar cliente vinculado</button>}
      </details>}
          {canCreateSale && <details className="pos-checkout-extras pos-cart-waiting"><summary>Carritos en espera</summary><div className="pos-waiting-controls">
            <input aria-label="Referencia del cliente en espera" placeholder="Referencia de espera (opcional)" maxLength={80}
              value={sale.waitingLabel} onChange={e=>sale.setWaitingLabel(e.target.value)} disabled={sale.busy || sale.unresolved || sale.sale!==null}/>
            <button data-testid="hold-cart" onClick={()=>void sale.holdCart()}
              disabled={sale.busy || sale.unresolved || !sale.shift || sale.lines.length===0 || sale.lines.length>200 || sale.sale!==null}>En espera</button>
            {sale.lines.length>200 && <small>Máximo 200 líneas por carrito en espera.</small>}
            <button data-testid="list-waiting" onClick={()=>void sale.listWaiting()} disabled={sale.busy}>Ver en espera</button>
            {sale.waitingCarts.length>0 && <ul aria-label="Clientes en espera">{sale.waitingCarts.map(cart=><li key={cart.id}>
              <button onClick={()=>void sale.resumeCart(cart)} disabled={sale.busy || sale.unresolved || sale.lines.length>0 || sale.sale!==null}>
                {cart.payload.label || "Cliente en espera"} · {cart.line_count} líneas
              </button>
              <button aria-label={`Eliminar ${cart.payload.label || "cliente en espera"}`}
                disabled={sale.busy || sale.unresolved || sale.sale!==null}
                onClick={()=>{if(window.confirm("¿Eliminar este carrito en espera? No se eliminarán ventas ni pagos.")) void sale.discardWaiting(cart);}}>Eliminar</button>
            </li>)}</ul>}
          </div></details>}
       {completed && sale.sale !== null && <div className="pos-payment-card-header pos-checkout-complete-totals">
          <div className="pos-payment-stat"><span>Total</span><strong data-testid="payable-amount"
            data-amount={sale.sale.payableAmount}>{formatScale6Display(sale.sale.payableAmount)}</strong></div>
          <div className="pos-payment-stat"><span>Abonado</span><strong data-testid="payment-covered"
            data-amount={confirmedCoverage ?? "0.000000"}>{formatScale6Display(confirmedCoverage ?? "0.000000")}</strong></div>
          <div className="pos-payment-stat"><span>Pendiente</span><strong data-testid="payment-remaining"
            data-amount={remainingAmount ?? undefined}>{formatScale6Display(remainingAmount)}</strong></div>
          <p className="pos-payment-sale-id">Venta <span data-testid="sale-id">{sale.sale.saleId}</span></p>
       </div>}
       <CashPaymentDialog
         open={showingCheckout}
         busy={sale.busy}
         canRegister={canRegisterCash && !sale.unresolved && sale.transfer?.status !== "CREATED" &&
           !unsettledFactus}
         payableAmountLabel={formatScale6Display(remainingAmount ?? sale.sale?.payableAmount ?? "0.000000")}
         previewPayable={previewPayable}
         onClose={closeCheckout}
         onConfirm={(tendered) => {
           void sale.chargeCash(tendered || undefined, paymentAmount || undefined);
         }}
         summary={sale.sale !== null && <div data-testid="sale-created">
          <div className="pos-payment-card-header">
            <div className="pos-payment-stat">
              <span>Total a pagar</span>
              <strong data-testid="payable-amount" data-amount={sale.sale.payableAmount}>{formatScale6Display(sale.sale.payableAmount)}</strong>
            </div>
            <div className="pos-payment-stat">
              <span>Abonado</span>
              <strong data-testid="payment-covered" data-amount={confirmedCoverage ?? "0.000000"}>{formatScale6Display(confirmedCoverage ?? "0.000000")}</strong>
            </div>
            <div className="pos-payment-stat">
              <span>Pendiente</span>
              <strong data-testid="payment-remaining" data-amount={remainingAmount ?? undefined}>{formatScale6Display(remainingAmount)}</strong>
            </div>
            {/* El identificador se muestra porque el cajero lo necesita para pedir
                el recibo: el cliente vuelve con una duda y hay que recuperarla. */}
            <p className="pos-payment-sale-id">Venta <span data-testid="sale-id">{sale.sale.saleId}</span></p>
          </div>
         </div>}
         methods={<div className="pos-checkout-methods" role="group" aria-label="Métodos de cobro">
           {canRegisterCash && <button type="button" data-testid="charge-cash-button"
             aria-pressed={availableMethod === "cash"} disabled={sale.busy} onClick={() => setMethod("cash")}>Efectivo</button>}
           {(canReportTransfer || canRefreshTransfer) && <button type="button" data-testid="charge-transfer-button"
             aria-pressed={availableMethod === "transfer"} disabled={sale.busy} onClick={() => setMethod("transfer")}>Transferencia</button>}
           {canRegisterCash && <button type="button" data-testid="charge-factus-button"
             aria-pressed={availableMethod === "factus"} disabled={sale.busy} onClick={() => setMethod("factus")}>FACTUS Pay</button>}
         </div>}
         cashSettings={<>
           {sale.transfer?.status === "CREATED" && <p role="status">Resuelve la transferencia pendiente antes de registrar efectivo.</p>}
           {unsettledFactus &&
             <p role="status">Comprueba el estado de FACTUS Pay antes de registrar efectivo.</p>}
           <details className="pos-checkout-extras"><summary>Cobro parcial en efectivo</summary>
             <label>Importe de este pago en efectivo<input data-testid="payment-amount-input" aria-label="Importe de este pago en efectivo" value={paymentAmount} placeholder={remainingAmount ?? sale.sale?.payableAmount} onChange={event => setPaymentAmount(event.target.value)} disabled={sale.busy || completed} inputMode="decimal" /></label>
           </details>
         </>}
         alternative={!canRegisterCash && !canReportTransfer && !canRefreshTransfer ?
           <p role="status">Este perfil puede preparar la venta, pero no tiene autorización para cobrar.</p> :
           availableMethod === "cash" ? undefined : availableMethod === "transfer" ?
           <section aria-label="Transferencia manual">
            {canReportTransfer && <fieldset className="pos-transfer-report" disabled={transferInputsLocked || unsettledFactus}>
              <legend>Reporte manual de transferencia</legend>
              <label>Importe de la transferencia
                <input value={transferAmount} placeholder={remainingAmount ?? ""}
                  onChange={event => setTransferAmount(event.target.value)} inputMode="decimal" />
              </label>
              <label>Canal de la transferencia
                <select value={transferProvider} onChange={event => setTransferProvider(event.target.value)}>
                  <option value="">Sin especificar</option>
                  <option value="NEQUI">Nequi</option>
                  <option value="BREB">Bre-B</option>
                  <option value="OTHER">Otro canal</option>
                </select>
              </label>
              <label>Referencia del comprobante
                <input type="text" value={transferReference} maxLength={128}
                  onChange={event => setTransferReference(event.target.value)} />
              </label>
              {exceedsTransferBalance && <p role="status">El importe reportado supera el saldo pendiente.</p>}
              <button
                type="button"
                data-testid="register-transfer-button"
                onClick={() => {
                  void sale.registerTransfer(
                    reportedTransferAmount ?? undefined, transferProvider || null, transferReference.trim() || null,
                  );
                }}
                disabled={transferInputsLocked || unsettledFactus || exceedsTransferBalance || (parseCopMicros(reportedTransferAmount ?? "") ?? 0n) <= 0n ||
                  (transferReference.trim() !== "" && transferProvider === "")}
              >
                Reportar transferencia
              </button>
            </fieldset>}
             {transferStatus}
           </section> :
           <section className="pos-checkout-factus" aria-label="FACTUS Pay">
             <p>Generar un QR no cierra la venta. Solo se registra el pago al verificarlo con el proveedor.</p>
             {hasConfirmedCoverage && !sale.factusPay ?
               <p role="status">FACTUS Pay inicia con el total de la venta. Para cobrar un saldo, usa otro medio disponible.</p> :
               sale.transfer?.status === "CREATED" ?
                 <p role="status">Resuelve primero la transferencia pendiente.</p> :
                 <div className="pos-checkout-factus-actions">
            <button
              data-testid="factus-pay-collect-button"
               className="pos-primary-action"
              onClick={() => { void sale.collectFactusPay(); }}
              disabled={sale.busy || sale.unresolved || sale.factusPay !== null}
            >
              Generar QR FACTUS Pay
            </button>
            <button
              data-testid="factus-pay-resume-button"
              onClick={() => { void sale.resumeFactusPay(); }}
              disabled={sale.busy || sale.unresolved || sale.factusPay !== null}
            >
              Recuperar FACTUS Pay
            </button>
                 </div>}
             {factusStatus}
           </section>}
         feedback={operationFeedback}
       />

      </section>
      </div>

      <div className="pos-sale-results" aria-live="polite">
      {sale.payment !== null && (
        sale.payment.sale_completed ? (
          <div className="pos-result-success" data-testid="sale-completed">
            Venta cobrada · cambio {sale.payment.change_amount ?? "0.000000"}
          </div>
        ) : (
          <div className="pos-result-pending" data-testid="payment-partial">
            Pago registrado ({sale.payment.outcome}) · cobertura{" "}
            <span data-testid="confirmed-coverage">{sale.payment.confirmed_coverage ?? "0.000000"}</span>
            {" "}· la venta aún no está cobrada
          </div>
        )
      )}

      {completed && transferStatus}
      {completed && factusStatus}
      {!showingCheckout && !completed && sale.transfer?.status === "CREATED" && (
        <p role="status">Transferencia pendiente de aprobación. Retoma el cobro para consultar su estado.</p>
      )}
      {!showingCheckout && !completed && sale.factusPay !== null && (
        <p role="status">FACTUS Pay pendiente de verificación. Retoma el cobro para consultar su estado.</p>
      )}

      {sale.closedShift !== null && (
        sale.closedShift.outcome === "CLOSED" ? (
          <div className="pos-result-success" data-testid="shift-close-result">
            Turno cerrado · esperado{" "}
            <span data-testid="shift-expected-cash">{sale.closedShift.expected_cash}</span>
            {" · contado "}
            <span data-testid="shift-counted-amount">{sale.closedShift.counted_amount}</span>
            {" · diferencia "}
            <strong data-testid="shift-difference">{sale.closedShift.difference_amount}</strong>
          </div>
        ) : (
          /* Un cierre rechazado no se disfraza: el código estable es la única
             pista accionable que tiene el cajero. */
          <div className="pos-result-pending" data-testid="shift-close-rejected">{sale.closedShift.outcome}</div>
        )
      )}
      </div>

      {!showingCheckout && operationFeedback}
      <button data-testid="reset-button" onClick={() => { if (!sale.reset()) return; setCheckoutOpen(false); setPaymentAmount(""); setMethod("cash"); }} disabled={sale.busy}>
        Nueva venta
      </button>
    </section>
  );
}
