import { describe, it, expect } from "vitest";
import { IPC_ALLOWED_CHANNELS, isAllowedChannel } from "../src/ipc-allowlist.js";

describe("ipc-allowlist", () => {
  it("contains exactly the ratified operational and commercial channels", () => {
    expect(Array.from(IPC_ALLOWED_CHANNELS)).toEqual([
      "pos:runtime.status.get",
      "pos:authorization.capabilities.get",
      "pos:operation.result.get",
      "pos:operation.confirm",
      "pos:session.activate",
      "pos:session.recover",
      "pos:local.operator.login",
      "pos:local.operator.session",
      "pos:local.operator.logout",
      "pos:hardware.command",
      "pos:cash.shift.open",
      "pos:cash.shift.close",
      "pos:sale.create",
      "pos:sale.cancel",
      "pos:payment.register.cash",
      "pos:payment.register.transfer",
      "pos:payment.transfer.confirm",
      "pos:payment.factus_pay.collect",
      "pos:payment.factus_pay.verify",
      "pos:payment.factus_pay.resume",
      "pos:payment.cancel",
      "pos:payment.get",
      "pos:payment.destination.get",
      "pos:customer.register",
      "pos:customer.get",
      "pos:customer.find",
      "pos:fiscal.document.issue",
      "pos:fiscal.document.list",
      "pos:fiscal.document.download",
      "pos:fiscal.numbering.sync",
      "pos:catalog.product.register",
      "pos:catalog.product.update",
      "pos:catalog.price.publish",
      "pos:catalog.media.put",
      "pos:catalog.media.clear",
      "pos:catalog.media.get",
      "pos:catalog.item.find",
      "pos:catalog.item.get",
      "pos:catalog.item.list",
      "pos:audit.event.list",
      "pos:admin.metrics.get",
      "pos:inventory.stock.receive",
      "pos:inventory.stock.adjust",
      "pos:inventory.stock.get",
      "pos:inventory.batch.list",
      "pos:inventory.batch.status",
      "pos:inventory.conversion.rule.approve",
      "pos:inventory.conversion.execute",
      "pos:sales.receipt.get",
      "pos:catalog.presentation.register",
      "pos:catalog.food_policy.upsert",
      "pos:pharmacy.establishment.upsert",
      "pos:pharmacy.profile.upsert",
      "pos:pharmacy.prescription.register",
      "pos:pharmacy.technical_receipt.register",
      "pos:pharmacy.sanitary_alert.register",
      "pos:bakery.recipe.draft.create",
      "pos:bakery.recipe.approve",
      "pos:bakery.production.order.create",
      "pos:bakery.production.order.plan",
      "pos:bakery.production.release",
      "pos:bakery.production.deviation.authorize",
      "pos:bakery.production.confirm",
      "pos:bakery.production.trace.get",
      "pos:inventory.transform.execute",
      "pos:cart.waiting.save",
      "pos:cart.waiting.list",
      "pos:cart.waiting.get",
      "pos:cart.waiting.discard",
      "pos:inventory.reservation.create",
      "pos:inventory.reservation.release",
    ]);
  });

  it("exposes every commercial channel with the pos: prefix", () => {
    for (const channel of [
      "pos:session.activate",
      "pos:session.recover",
      "pos:local.operator.login",
      "pos:local.operator.session",
      "pos:local.operator.logout",
      "pos:hardware.command",
      "pos:cash.shift.open",
      "pos:cash.shift.close",
      "pos:sale.create",
      "pos:sale.cancel",
      "pos:payment.register.cash",
      "pos:payment.register.transfer",
      "pos:payment.transfer.confirm",
      "pos:payment.factus_pay.collect",
      "pos:payment.factus_pay.verify",
      "pos:payment.factus_pay.resume",
      "pos:payment.cancel",
      "pos:payment.get",
      "pos:payment.destination.get",
      "pos:customer.register",
      "pos:customer.get",
      "pos:customer.find",
      "pos:fiscal.document.issue",
      "pos:fiscal.document.list",
      "pos:fiscal.document.download",
      "pos:fiscal.numbering.sync",
      "pos:catalog.product.register",
      "pos:catalog.product.update",
      "pos:catalog.price.publish",
      "pos:catalog.media.put",
      "pos:catalog.media.clear",
      "pos:catalog.media.get",
      "pos:catalog.presentation.register",
      "pos:catalog.food_policy.upsert",
      "pos:pharmacy.establishment.upsert",
      "pos:pharmacy.profile.upsert",
      "pos:pharmacy.prescription.register",
      "pos:pharmacy.technical_receipt.register",
      "pos:pharmacy.sanitary_alert.register",
      "pos:bakery.recipe.draft.create",
      "pos:bakery.recipe.approve",
      "pos:bakery.production.order.create",
      "pos:bakery.production.order.plan",
      "pos:bakery.production.release",
      "pos:bakery.production.deviation.authorize",
      "pos:bakery.production.confirm",
      "pos:bakery.production.trace.get",
      "pos:catalog.item.find",
      "pos:catalog.item.get",
      "pos:catalog.item.list",
      "pos:audit.event.list",
      "pos:admin.metrics.get",
      "pos:inventory.stock.receive",
      "pos:inventory.stock.adjust",
      "pos:inventory.stock.get",
      "pos:inventory.batch.list",
      "pos:inventory.batch.status",
      "pos:inventory.conversion.rule.approve",
      "pos:inventory.conversion.execute",
      "pos:inventory.transform.execute",
      "pos:cart.waiting.save",
      "pos:cart.waiting.list",
      "pos:cart.waiting.get",
      "pos:cart.waiting.discard",
      "pos:inventory.reservation.create",
      "pos:inventory.reservation.release",
      "pos:sales.receipt.get",
    ]) {
      expect(isAllowedChannel(channel)).toBe(true);
      // El nombre sin prefijo pertenece a la frontera main ↔ servicio y no
      // debe ser invocable desde el renderer (`DEC-014` §3.2).
      expect(isAllowedChannel(channel.slice("pos:".length))).toBe(false);
    }
  });

  it("accepts each channel in the allowlist", () => {
    for (const ch of IPC_ALLOWED_CHANNELS) {
      expect(isAllowedChannel(ch)).toBe(true);
    }
  });

  it("rejects the handshake channel — renderer must not initiate handshake", () => {
    expect(isAllowedChannel("pos:runtime.handshake")).toBe(false);
  });

  it("rejects arbitrary channels not in the allowlist", () => {
    expect(isAllowedChannel("pos:unknown")).toBe(false);
    expect(isAllowedChannel("fs:read")).toBe(false);
    expect(isAllowedChannel("shell:open")).toBe(false);
    expect(isAllowedChannel("ipcRenderer")).toBe(false);
    expect(isAllowedChannel("")).toBe(false);
  });

  it("rejects channels that are prefixes or supersets of allowed ones", () => {
    expect(isAllowedChannel("pos:")).toBe(false);
    expect(isAllowedChannel("pos:runtime.status.get.extra")).toBe(false);
    expect(isAllowedChannel("pos:operation")).toBe(false);
  });
});
