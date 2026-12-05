import { afterEach, expect, it, vi } from "vitest";
import { BusinessClient } from "../../renderer/src/business-client.js";

afterEach(() => vi.unstubAllGlobals());

it("calls default browser fetch without assigning it the BusinessClient receiver", async () => {
  const strictBrowserFetch = vi.fn(function (this: unknown, _input: RequestInfo | URL, _init?: RequestInit) {
    // Browser fetch is a Web IDL method. Calling it as client.transport()
    // with a BusinessClient receiver throws Illegal invocation in Chromium.
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    return Promise.resolve(Response.json({ contexts: [], truncated: false }));
  });
  vi.stubGlobal("fetch", strictBrowserFetch);
  await expect(new BusinessClient("https://business.example.test").contexts()).resolves.toEqual({
    contexts: [], truncated: false,
  });
  expect(strictBrowserFetch).toHaveBeenCalledWith("https://business.example.test/v1/business/contexts",
    expect.objectContaining({ method: "POST", credentials: "same-origin", redirect: "error" }));
});
