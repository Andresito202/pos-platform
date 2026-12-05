import type { TargetedOfferRow } from "@pos-platform/contracts";

const date = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" });
const states = { ACTIVE: "Vigente", EXPIRED: "Vencida", REVOKED: "Retirada" } as const;

export function TargetedOfferDisplay({ offer }: { offer: TargetedOfferRow }) {
  return <div>
    <h3>{offer.title}</h3>
    <p>{offer.companyName} · {offer.kind === "EARLY_PAYMENT" ? "Pronto pago" : "Oferta especial"}</p>
    <p><strong>{offer.discountPercent} % propuesto</strong> · {states[offer.status]} · Hasta {date.format(new Date(offer.expiresAt))} (Colombia)</p>
    <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{offer.terms}</p>
  </div>;
}
