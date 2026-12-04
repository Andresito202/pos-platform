import type { IncomingMessage, ServerResponse } from "node:http";
import { createPrivateKey, type KeyObject } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import type { Pool } from "@pos-platform/database-postgres";
import { MerchantDestinationDeviceRoutes } from "./merchant-destination-device-routes.js";
import { CentralMerchantDestinationPublisher } from "./merchant-destination-snapshot-publisher.js";

const PATH = /^\/v1\/commercial\/merchant-destinations\/(snapshot|floor|ack)$/;
const MAX_BODY_BYTES = 1_024;

function reply(response: ServerResponse, status: number, body: unknown): true {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(typeof body === "string" ? body : JSON.stringify(body));
  return true;
}

export interface MerchantDestinationDeviceHttpProvision {
  readonly keyPath: string;
  readonly keyId: string;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly environment: "SANDBOX" | "STAGING" | "PRODUCTION";
  readonly snapshotLifetimeMs?: number;
}

/**
 * QR-001 device-proof routes mounted on the current Central HTTPS listener.
 * Does not revive tip #103 isolated-commercial-https; composes into main.ts
 * the same way merchant-payment-notice-ingest already does for QR-002.
 */
export function createMerchantDestinationDeviceHandler(
  pool: Pool,
  origin: string,
  provision: MerchantDestinationDeviceHttpProvision,
  readBody: (request: IncomingMessage, maxBytes: number) => Promise<string>,
  allowRate: (bucket: string) => boolean | Promise<boolean>,
): (request: IncomingMessage, response: ServerResponse) => Promise<boolean> {
  const host = new URL(origin).host;
  const stat = lstatSync(provision.keyPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) {
    throw Error("QR001_PRIVATE_KEY_FILE_INVALID");
  }
  const privateKey: KeyObject = createPrivateKey(readFileSync(provision.keyPath));
  const publisher = new CentralMerchantDestinationPublisher(pool, {
    purpose: "MERCHANT_DESTINATION_SNAPSHOT",
    environment: provision.environment,
    keyId: provision.keyId,
    privateKey,
    validFrom: provision.validFrom,
    validUntil: provision.validUntil,
    snapshotLifetimeMs: provision.snapshotLifetimeMs ?? 3_600_000,
  });
  const routes = new MerchantDestinationDeviceRoutes(pool, publisher);

  return async (request, response) => {
    const match = request.url?.match(PATH);
    if (!match) return false;
    if (request.method !== "POST") return reply(response, 405, { code: "METHOD_NOT_ALLOWED" });
    if (request.headers.host !== host) return reply(response, 421, { code: "CENTRAL_HOST_REJECTED" });
    if (request.headers.origin || request.headers.cookie || request.headers["sec-fetch-site"]) {
      return reply(response, 403, { code: "QR001_BROWSER_CONTEXT_FORBIDDEN" });
    }
    if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
      return reply(response, 400, { code: "INVALID_MERCHANT_DESTINATION" });
    }
    const authorization = request.headers.authorization;
    const requestId = request.headers["x-request-id"]?.toString();
    const correlationId = request.headers["x-correlation-id"]?.toString();
    if (!authorization || !requestId || !correlationId) {
      return reply(response, 400, { code: "INVALID_MERCHANT_DESTINATION" });
    }
    try {
      if (!(await allowRate(`${request.socket.remoteAddress ?? "unknown"}:merchant-destination`))) {
        return reply(response, 429, { code: "RATE_LIMITED" });
      }
    } catch {
      return reply(response, 503, { code: "MERCHANT_DESTINATION_UNAVAILABLE" });
    }
    let body: string;
    try {
      body = await readBody(request, MAX_BODY_BYTES);
    } catch {
      return reply(response, 413, { code: "PAYLOAD_TOO_LARGE" });
    }
    const action = match[1] as "snapshot" | "floor" | "ack";
    const result = await routes.handle(action, {
      authorization,
      requestId,
      correlationId,
      body,
    });
    if (result === null) return reply(response, 401, { code: "QR001_DEVICE_PROOF_REJECTED" });
    return reply(response, 200, result);
  };
}
