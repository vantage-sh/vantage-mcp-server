/// <reference path="../../worker-configuration.d.ts" />

import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/cf-worker";
import type { AppEnv } from "../../src/env";

vi.mock("agents/mcp", () => {
  const handler = {
    fetch: async (_request: Request, _env: unknown, ctx: ExecutionContext & { props?: unknown }) =>
      Response.json(ctx.props),
  };
  return {
    // biome-ignore lint/complexity/noStaticOnlyClass: The Worker subclasses McpAgent; only its transport is stubbed.
    McpAgent: class {
      static serve() {
        return handler;
      }
    },
  };
});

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

  it("passes API-token credentials through the deployed provider without a validation fetch", async () => {
    const core = vi.fn(async () => Response.json({ bearer_token: { scope: ["read"] }, workspaces: [] }));
    vi.stubGlobal("fetch", core);
    const response = await worker.fetch(
      new Request("https://mcp.example/mcp", {
        headers: { Authorization: "Bearer vntg_tkn_service", "X-Vantage-Agent-Delegation": "must-not-forward" },
      }),
      env(),
      { waitUntil: vi.fn() } as unknown as ExecutionContext
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tokenSet: { accessToken: "vntg_tkn_service" } });
    expect(core).not.toHaveBeenCalled();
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
