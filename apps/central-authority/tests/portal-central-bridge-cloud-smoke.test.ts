/**
 * Isolated cloud smoke: Portal-shaped provisioning client → Central bridge HTTP.
 * Does not claim staging or commercial certification.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMERCIAL_BRIDGE_KEY_HEADER, uuidV7 } from "@pos-platform/contracts";
import {
  CommercialPortalBridgeService,
  MemoryCommercialPortalBridgeStore,
  createCommercialPortalBridgeHandler,
} from "../src/commercial-portal-bridge/index.js";
import { ExplicitTestGlobalSessionGate } from "./commercial-portal-test-gate.js";

const BRIDGE_KEY = "cloud-smoke-bridge-key-min-32-chars!!!";
const TRIAL_KEY = "cloud-smoke-trial-key-min-32-chars!!!!";

describe("portal → central commercial bridge cloud smoke", () => {
  let baseUrl: string;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const store = new MemoryCommercialPortalBridgeStore();
    const gate = new ExplicitTestGlobalSessionGate();
    const bridge = new CommercialPortalBridgeService(store, {
      bridgeKey: BRIDGE_KEY,
      trialWebhookKey: TRIAL_KEY,
      isGlobalSessionActive: (sessionId) => gate.isSessionActive(sessionId),
    });
    const handle = createCommercialPortalBridgeHandler(bridge, gate);
    const server = createServer(async (req, res) => {
      const handled = await handle(req, res);
      if (!handled) {
        res.writeHead(404);
        res.end("{}");
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    baseUrl = `http://127.0.0.1:${addr.port}`;
    close = () =>
      new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  afterAll(async () => {
    await close();
  });

  async function portalStyleProvision(headers: Record<string, string>, body: unknown) {
    // Mirrors camacho-pos-comercial ProvisioningService.attemptSend transport.
    return fetch(`${baseUrl}/v1/commercial/provisioning`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": uuidV7(),
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  }

  const payload = {
    orderId: uuidV7(),
    orderNumber: "CLOUD-SMOKE-1",
    customerEmail: "smoke@commercial.test",
    licenseUnits: 1,
    cajaRule: "ONE_LICENSE_ONE_CAJA" as const,
    items: [{ label: "Caja", quantity: 1 }],
  };

  it("rejects Portal calls without the bridge header", async () => {
    const res = await portalStyleProvision({}, payload);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("COMMERCIAL_BRIDGE_FORBIDDEN");
  });

  it("rejects Portal calls with an incorrect bridge key", async () => {
    const res = await portalStyleProvision(
      { [COMMERCIAL_BRIDGE_KEY_HEADER]: "incorrect-bridge-key-min-32-characters!" },
      payload,
    );
    expect(res.status).toBe(403);
  });

  it("accepts a Portal-shaped provisioning request with the shared key", async () => {
    const res = await portalStyleProvision(
      { [COMMERCIAL_BRIDGE_KEY_HEADER]: BRIDGE_KEY },
      payload,
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.fulfillment === "QUEUED" || json.fulfillment === "ISSUED").toBe(true);
    expect(typeof json.provisioningId).toBe("string");
  });
});
