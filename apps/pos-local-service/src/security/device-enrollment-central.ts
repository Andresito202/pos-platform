import {
  DeviceEnrollmentRequestSchema,
  DeviceEnrollmentResultSchema,
  type DeviceEnrollmentResult,
  uuidV7,
  validateCommercialHttpsOrigin,
} from "@pos-platform/contracts";
import type { DeviceTrustVerifier } from "@pos-platform/device-trust";
import {
  DeviceEnrollmentService,
  type EnrollmentDecision,
} from "./device-enrollment-service.js";

export const DEVICE_ENROLLMENT_PATH = "/v1/device-enrollment";

export type DeviceEnrollmentCentralTransport = typeof fetch;

export type DeviceEnrollmentCentralOutcome = {
  readonly decision: EnrollmentDecision;
  readonly result: DeviceEnrollmentResult | null;
};

/**
 * Thin local → Central enrollment client.
 *
 * Reuses DeviceEnrollmentService.prepare/complete and Central's existing
 * POST /v1/device-enrollment boundary. Transport bearer is never treated as
 * device identity (activation binding + Ed25519 proof stay authoritative).
 */
export async function submitDeviceEnrollmentToCentral(input: {
  readonly origin: string;
  readonly authorization: string;
  readonly activation: unknown;
  readonly enrollment: DeviceEnrollmentService;
  readonly verifier: DeviceTrustVerifier;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly requestId?: string;
  readonly correlationId?: string;
}, transport: DeviceEnrollmentCentralTransport = fetch): Promise<DeviceEnrollmentCentralOutcome> {
  const origin = validateCommercialHttpsOrigin(input.origin);
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0) {
    throw new Error("DEVICE_ENROLLMENT_TIMEOUT_INVALID");
  }
  if (!input.authorization.trim()) {
    throw new Error("DEVICE_ENROLLMENT_TRANSPORT_UNAUTHORIZED");
  }

  const prepared = input.enrollment.prepare(input.activation);
  if (prepared.decision !== "READY" || prepared.request === null) {
    return { decision: prepared.decision, result: null };
  }

  const request = DeviceEnrollmentRequestSchema.parse(prepared.request);
  const requestId = input.requestId ?? uuidV7();
  const correlationId = input.correlationId ?? uuidV7();
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)])
    : AbortSignal.timeout(input.timeoutMs);

  const response = await transport(new URL(DEVICE_ENROLLMENT_PATH, origin), {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal,
    headers: {
      authorization: input.authorization,
      "content-type": "application/json",
      "x-request-id": requestId,
      "x-correlation-id": correlationId,
    },
    body: JSON.stringify(request),
  });

  if (response.status !== 200 || !response.headers.get("content-type")?.startsWith("application/json")) {
    throw new Error("DEVICE_ENROLLMENT_CENTRAL_REJECTED");
  }

  const body = await response.json() as {
    status?: unknown;
    result_code?: unknown;
    result?: unknown;
  };
  if (body.status !== "SUCCEEDED" || body.result_code !== "ENROLLED") {
    throw new Error(
      typeof body.result_code === "string" && body.result_code.length > 0
        ? body.result_code
        : "DEVICE_ENROLLMENT_CENTRAL_REJECTED",
    );
  }

  const result = input.enrollment.complete(body.result, input.verifier);
  return { decision: "READY", result: DeviceEnrollmentResultSchema.parse(result) };
}
