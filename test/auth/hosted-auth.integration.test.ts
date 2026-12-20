/// <reference path="../../worker-configuration.d.ts" />

import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/cf-worker";
import type { AppEnv } from "../../src/env";

vi.mock("@sentry/cloudflare", () => ({
  withSentry: (_options: unknown, handler: unknown) => handler,
  captureMessage: vi.fn(),
}));

function env() {
  return {
    VANTAGE_API_HOST: "https://core.example",
    SELF_CALLBACK_URL: "https://mcp.example/callback",
    CF_VERSION_METADATA: { id: "test" },
    OAUTH_KV: { get: vi.fn(async () => null) },
    OTEL_TRACES_SAMPLE_RATE: "0",
  } as unknown as AppEnv;
}

describe("hosted Worker authentication wiring", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps native client registration and redirects resource errors only to registered callbacks", async () => {
    const bindings = env();
    const records = new Map<string, string>();
    bindings.OAUTH_KV = {
      async get(key: string, options?: { type?: string }) {
        const value = records.get(key);
        return options?.type === "json" && value ? JSON.parse(value) : (value ?? null);
      },
      async put(key: string, value: string) {
        records.set(key, value);
      },
    } as unknown as KVNamespace;
    const request = (path: string, init?: RequestInit) =>
      worker.fetch(new Request(`https://mcp.example${path}`, init), bindings, {
        waitUntil: vi.fn(),
      } as unknown as ExecutionContext);
    const callback = "cursor://anysphere.cursor-mcp/oauth/callback";
    const registration = await request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [callback], token_endpoint_auth_method: "none" }),
    });
    expect(registration.status).toBe(201);
    const { client_id } = (await registration.json()) as { client_id: string };
    const params = new URLSearchParams({
      client_id,
      response_type: "code",
      redirect_uri: callback,
      resource: "https://mcp.example/sse",
      code_challenge: "c".repeat(43),
      code_challenge_method: "S256",
      state: "test",
    });
    const rejected = await request(`/authorize?${params}`);
    expect(rejected.status).toBe(302);
    const location = new URL(rejected.headers.get("location")!);
    expect(location.href.split("?")[0]).toBe(callback);
    expect(location.searchParams.get("error")).toBe("invalid_target");
    expect(location.searchParams.get("state")).toBe("test");
    params.set("redirect_uri", "https://unregistered.example/callback");
    const invalid = await request(`/authorize?${params}`);
    expect(invalid.status).toBe(400);
    expect(invalid.headers.has("location")).toBe(false);
  });

  it.each(["production", "staging", "development"] as const)("scopes the token override in %s", async (environment) => {
    const core = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ workspaces: [] }));
    vi.stubGlobal("fetch", core);
    const bindings = { ...env(), ENVIRONMENT: environment, VANTAGE_MCP_TOKEN: "dev" } as unknown as AppEnv;
    const call = (headers: Record<string, string>) =>
      worker.fetch(
        new Request("https://mcp.example/mcp", {
          method: "POST",
          headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...headers },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get-myself", arguments: {} },
          }),
        }),
        bindings,
        { waitUntil: vi.fn() } as unknown as ExecutionContext
      );
    const anonymous = await call({});
    if (environment === "development") {
      expect(anonymous.status).toBe(200);
    } else {
      expect(anonymous.status).toBe(401);
      expect(core).not.toHaveBeenCalled();
      expect((await call({ Authorization: "Bearer vntg_real" })).status).toBe(200);
    }
    expect(core).toHaveBeenCalledOnce();
    const [url, init] = core.mock.calls[0];
    expect(url).toBe("https://core.example/v2/me");
    expect(new Headers(init.headers).get("authorization")).toBe(
      environment === "development" ? "Bearer dev" : "Bearer vntg_real"
    );
  });

  it("routes API-token calls through the stateless SDK without a separate validation fetch", async () => {
    const core = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ bearer_token: { scope: ["read"] }, workspaces: [] })
    );
    vi.stubGlobal("fetch", core);
    const response = await worker.fetch(
      new Request("https://mcp.example/mcp", {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          Authorization: "Bearer vntg_tkn_service",
          "X-Vantage-Agent-Delegation": "must-not-forward",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get-myself", arguments: {} },
        }),
      }),
      env(),
      { waitUntil: vi.fn() } as unknown as ExecutionContext
    );

    expect(response.status).toBe(200);
    expect(response.headers.has("Mcp-Session-Id")).toBe(false);
    expect(await response.text()).toContain('"isError":false');
    expect(core).toHaveBeenCalledTimes(1);
    const [url, init] = core.mock.calls[0];
    expect(url).toBe("https://core.example/v2/me");
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer vntg_tkn_service");
    expect(headers.has("X-Vantage-Agent-Delegation")).toBe(false);
  });

  it.each(["/sse", "/sse/message"])("no longer serves the retired SSE endpoint at %s", async (path) => {
    vi.stubGlobal("fetch", vi.fn());
    const response = await worker.fetch(
      new Request(`https://mcp.example${path}`, { headers: { Authorization: "Bearer vntg_tkn_service" } }),
      env(),
      { waitUntil: vi.fn() } as unknown as ExecutionContext
    );

    expect(response.status).toBe(404);
  });
});
