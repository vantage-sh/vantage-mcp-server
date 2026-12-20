import OAuthProvider, { getOAuthApi, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import * as oauth from "oauth4webapi";
import { afterEach, expect, it, vi } from "vitest";
import { unstable_readConfig } from "wrangler";
import { resolveVantageToken } from "../../src/auth/external-token";
import { createAuthRouter } from "../../src/auth/request-router";
import type { AppEnv } from "../../src/env";
import { logger } from "../../src/logger";
import { statelessMcpHandler } from "../../src/mcp/stateless";
import { AI_USAGE_TOOL_NAMES } from "../../src/tools/ai-usage/gating";
import { getRegisteredTool } from "../../src/tools/structure/registerTool";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function executionContext(props: unknown = {}) {
  return { props, waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;
}

function makeKv() {
  const values = new Map<string, string>();
  return {
    async get(key: string, options?: { type?: string }) {
      const value = values.get(key);
      return options?.type === "json" && value ? JSON.parse(value) : (value ?? null);
    },
    async put(key: string, value: string) {
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
    async list(options?: { prefix?: string }) {
      return {
        keys: [...values.keys()].filter((key) => key.startsWith(options?.prefix ?? "")).map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

function authFixture() {
  const env = {
    VANTAGE_API_HOST: "https://api.example",
    ENVIRONMENT: "staging",
    MCP_READ_ONLY: false,
    OAUTH_KV: makeKv(),
  } as unknown as AppEnv;
  const options: OAuthProviderOptions<AppEnv> = {
    apiHandlers: { "/mcp": statelessMcpHandler },
    resolveExternalToken: resolveVantageToken,
    resourceMetadata: { resource: "https://mcp.example/mcp" },
    defaultHandler: { fetch: () => new Response("Not found", { status: 404 }) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
  };
  const provider = createAuthRouter(new OAuthProvider(options), statelessMcpHandler);
  const helpers = getOAuthApi(options, env);
  async function issueToken(upstreamToken: string, { legacy = false, readOnly = false } = {}) {
    const client = await helpers.createClient({
      redirectUris: ["http://localhost/callback"],
      tokenEndpointAuthMethod: "none",
    });
    const verifier = "v".repeat(43);
    const { redirectTo } = await helpers.completeAuthorization({
      metadata: {},
      userId: upstreamToken,
      revokeExistingGrants: false,
      scope: [],
      props: {
        ...(legacy ? {} : { authKind: "oauth-v2", readOnly }),
        claims: { sub: upstreamToken, email: "member@example.com", email_verified: true },
        tokenSet: { accessToken: upstreamToken },
      },
      request: {
        clientId: client.clientId,
        codeChallenge: await oauth.calculatePKCECodeChallenge(verifier),
        codeChallengeMethod: "S256",
        redirectUri: "http://localhost/callback",
        responseType: "code",
        scope: [],
        state: "test",
      },
    });
    const response = await provider.fetch(
      new Request("https://mcp.example/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: client.clientId,
          code: new URL(redirectTo).searchParams.get("code")!,
          code_verifier: verifier,
          grant_type: "authorization_code",
          redirect_uri: "http://localhost/callback",
        }),
      }),
      env,
      executionContext()
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { access_token: string }).access_token;
  }
  return { env, provider, issueToken };
}

it.each(["2025-11-25", "2026-07-28"])(
  "serves %s HTTP clients through real OAuth verification without Durable Objects or session IDs",
  async (version) => {
    const attribution = vi.spyOn(logger, "withTags");
    const apiCalls: { path: string; auth: string | null; trace: string | null }[] = [];
    const takeCorePaths = () => apiCalls.splice(0).map((call) => call.path);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit) => {
        const headers = new Headers(init.headers);
        const auth = headers.get("authorization");
        const path = new URL(String(input)).pathname;
        apiCalls.push({ path, auth, trace: headers.get("traceparent") });
        // Give only the non-owner AI Usage access to exercise the gates independently.
        if (path === "/v2/ai_usage_reports") {
          return auth === "Bearer member"
            ? Response.json({ ai_usage_reports: [] })
            : Response.json({ errors: [{ message: "Resource not found." }] }, { status: 404 });
        }
        if (path === "/v2/ai_usage/filters") return Response.json({ has_telemetry: true });
        return Response.json({ is_account_owner: auth === "Bearer owner", workspaces: [], name: auth });
      })
    );
    const { env, provider, issueToken } = authFixture();
    const ownerToken = await issueToken("owner");
    const memberToken = await issueToken("member");
    const requests: Headers[] = [];
    const modernResults: any[] = [];
    const httpFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.headers.get("authorization") === `Bearer ${ownerToken}`)
        req.headers.set("traceparent", "00-11111111111111111111111111111111-2222222222222222-01");
      requests.push(req.headers);
      const response = await provider.fetch(req, env, executionContext());
      expect(response.headers.has("mcp-session-id")).toBe(false);
      if (
        req.headers.get("mcp-protocol-version") === "2026-07-28" &&
        response.headers.get("content-type")?.includes("application/json")
      )
        modernResults.push(await response.clone().json());
      return response;
    };
    const makeClient = (name: string) =>
      new Client(
        { name, version: "1" },
        {
          versionNegotiation: { mode: version === "2025-11-25" ? "legacy" : { pin: version } },
        }
      );
    const owner = makeClient("owner");
    const member = makeClient("member");
    const makeTransport = (token: string) =>
      new StreamableHTTPClientTransport(new URL("https://mcp.example/mcp"), {
        fetch: httpFetch,
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
    try {
      await owner.connect(makeTransport(ownerToken));
      await member.connect(makeTransport(memberToken));
      expect(owner.getNegotiatedProtocolVersion()).toBe(version);
      expect(member.getNegotiatedProtocolVersion()).toBe(version);
      expect(attribution).toHaveBeenCalledWith(
        expect.objectContaining({ mcp_client_name: "owner", mcp_client_version: "1", mcp_transport: "streamable-http" })
      );
      const ownerTools = await owner.listTools();
      const memberTools = await member.listTools();
      expect(ownerTools.tools.some((tool) => tool.name === "list-access-policies")).toBe(true);
      expect(memberTools.tools.some((tool) => tool.name === "list-access-policies")).toBe(false);
      for (const name of AI_USAGE_TOOL_NAMES) {
        expect(ownerTools.tools.some((tool) => tool.name === name)).toBe(false);
        expect(memberTools.tools.some((tool) => tool.name === name)).toBe(true);
      }
      expect(takeCorePaths().sort()).toEqual(["/v2/ai_usage_reports", "/v2/ai_usage_reports", "/v2/me", "/v2/me"]);
      const results = await Promise.all([
        owner.callTool({
          name: "get-myself",
          arguments: {},
        }),
        member.callTool({ name: "get-myself", arguments: {} }),
      ]);
      expect(results[0]).toMatchObject({
        isError: false,
        content: [{ type: "text", text: expect.stringContaining("Bearer owner") }],
      });
      expect(results[1]).toMatchObject({
        isError: false,
        content: [{ type: "text", text: expect.stringContaining("Bearer member") }],
      });
      expect(
        apiCalls.some(
          (call) => call.auth === "Bearer owner" && call.trace?.startsWith("00-11111111111111111111111111111111-")
        )
      ).toBe(true);
      expect(
        apiCalls.some(
          (call) => call.auth === "Bearer member" && call.trace?.startsWith("00-11111111111111111111111111111111-")
        )
      ).toBe(false);
      const resources = await member.listResources();
      expect(resources.resources.length).toBeGreaterThan(0);
      expect(await member.readResource({ uri: resources.resources[0].uri })).toMatchObject({
        contents: [{ mimeType: "text/markdown" }],
      });
      // The two get-myself calls and resource reads need no extra checks.
      expect(takeCorePaths()).toEqual(["/v2/me", "/v2/me"]);
      // An Access Policy call runs the owner lookup and is refused for members.
      await expect(member.callTool({ name: "list-access-policies", arguments: {} })).rejects.toMatchObject({
        code: -32602,
      });
      expect(takeCorePaths()).toEqual(["/v2/me"]);
      const filters = { name: "list-ai-usage-filters", arguments: {} };
      await expect(owner.callTool(filters)).rejects.toMatchObject({ code: -32602 });
      expect(takeCorePaths()).toEqual(["/v2/ai_usage_reports"]);
      await expect(member.callTool(filters)).resolves.toMatchObject({ isError: false });
      expect(takeCorePaths()).toEqual(["/v2/ai_usage_reports", "/v2/ai_usage/filters"]);
      if (version === "2026-07-28") {
        expect(
          requests.some(
            (headers) => headers.get("mcp-method") === "tools/call" && headers.get("mcp-name") === "get-myself"
          )
        ).toBe(true);
        expect(modernResults.find((body) => body.result?.tools)).toMatchObject({
          result: { ttlMs: 0, cacheScope: "private" },
        });
      }
      for (const authorization of [undefined, "Bearer invalid-token"]) {
        const response = await provider.fetch(
          new Request("https://mcp.example/mcp", {
            method: "POST",
            headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
            body: "{}",
          }),
          env,
          executionContext()
        );
        expect(response.status).toBe(401);
      }
      for (const method of ["GET", "DELETE"]) {
        const response = await httpFetch("https://mcp.example/mcp", {
          method,
          headers: { Authorization: `Bearer ${memberToken}` },
        });
        expect(response.status).toBe(405);
      }
    } finally {
      await owner.close();
      await member.close();
    }
  },
  15000
);

it("does not authenticate directly from a raw Authorization header", async () => {
  const response = await statelessMcpHandler.fetch(
    new Request("https://mcp.example/mcp", { headers: { Authorization: "Bearer arbitrary" } }),
    {} as AppEnv,
    executionContext()
  );
  expect(response.status).toBe(401);
});

// A synthetic Request with an AbortController works in Node even if workerd
// doesn't emit disconnects or pass the incoming signal through to fetch.
it.each(["development", "staging", "production"])("enables disconnect propagation in %s", (env) => {
  const config = unstable_readConfig({ config: "wrangler.jsonc", env }, { hideWarnings: true });
  expect(config.compatibility_flags).toEqual(
    expect.arrayContaining(["enable_request_signal", "request_signal_passthrough"])
  );
});

it("aborts the Core fetch when the modern HTTP exchange is cancelled while another request completes", async () => {
  let started!: () => void;
  let aborted!: () => void;
  const toolStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const coreAborted = new Promise<void>((resolve) => {
    aborted = resolve;
  });
  let coreSignal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: unknown, init: RequestInit) => {
      if (new Headers(init.headers).get("authorization") === "Bearer cancelled") {
        coreSignal = init.signal!;
        started();
        return new Promise<Response>((_resolve, reject) =>
          coreSignal!.addEventListener(
            "abort",
            () => {
              aborted();
              reject(coreSignal!.reason);
            },
            { once: true }
          )
        );
      }
      return Response.json({ is_account_owner: false, workspaces: [] });
    })
  );
  const env = { VANTAGE_API_HOST: "https://api.example", ENVIRONMENT: "staging" } as AppEnv;
  const controller = new AbortController();
  const request = (signal?: AbortSignal) =>
    new Request("https://mcp.example/mcp", {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "get-myself",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get-myself",
          arguments: {},
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
            [CLIENT_INFO_META_KEY]: { name: "test", version: "1" },
            [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        },
      }),
    });
  const cancelled = Promise.resolve(
    statelessMcpHandler.fetch(
      request(controller.signal),
      env,
      executionContext({ authKind: "api-token", tokenSet: { accessToken: "cancelled" } })
    )
  ).catch((error) => error);
  await toolStarted;
  const healthy = await statelessMcpHandler.fetch(
    request(),
    env,
    executionContext({ authKind: "api-token", tokenSet: { accessToken: "healthy" } })
  );
  expect(healthy.status).toBe(200);
  expect(await healthy.json()).toMatchObject({ result: { isError: false } });
  controller.abort(new Error("HTTP exchange cancelled"));
  await coreAborted;
  expect(coreSignal?.aborted).toBe(true);
  await cancelled;
});

it("routes delegated calls to Core and gives Authorization precedence without mixing credentials", async () => {
  const { provider, env } = authFixture();
  const received: Headers[] = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    received.push(new Headers(init.headers));
    return Response.json({ is_account_owner: false, workspaces: [] });
  });
  const call = (authorization?: string) =>
    provider.fetch(
      new Request("https://mcp.example/mcp", {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "X-Vantage-Agent-Delegation": "agent",
          "X-Vantage-Other": "ignored",
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get-myself", arguments: {} },
        }),
      }),
      env,
      executionContext()
    );
  for (const authorization of [undefined, "Bearer vntg_test"]) {
    const response = await call(authorization);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"isError":false');
  }
  expect((await call("Bearer invalid")).status).toBe(401);
  expect(received).toHaveLength(2);
  expect(received[0].get("X-Vantage-Agent-Delegation")).toBe("agent");
  expect(received[0].has("Authorization")).toBe(false);
  expect(received[1].get("Authorization")).toBe("Bearer vntg_test");
  expect(received[1].has("X-Vantage-Agent-Delegation")).toBe(false);
  expect(received.every((headers) => !headers.has("X-Vantage-Other"))).toBe(true);
});

it("keeps other paths unavailable even with the development token override", async () => {
  const response = await statelessMcpHandler.fetch(
    new Request("https://mcp.example/sse"),
    { VANTAGE_MCP_TOKEN: "dev" } as unknown as AppEnv,
    executionContext()
  );
  expect(response.status).toBe(404);
});

const restrictedCalls = [
  { name: "create-billing-rule", arguments: { type: "exclusion", title: "Test", charge_type: "Support" } },
  { name: "update-billing-rule", arguments: { billing_rule_token: "bllng_rule_123", title: "Test" } },
  { name: "create-custom-calculation", arguments: { title: "Test", filter: { filter: "", usage_unit: null } } },
  { name: "update-custom-calculation", arguments: { custom_calculation_token: "cstm_clcltn_123", title: "Test" } },
];
const getCanvas = { name: "get-canvas", arguments: { canvas_token: "cnvs_abc123" } };
const folder = { name: "create-folder", arguments: { title: "Test", type: "CostFolder" } };

it.each(["oauth", "api-token", "delegation"])("enforces hosted tool policy for %s", async (kind) => {
  const { env, provider, issueToken } = authFixture();
  const headers = new Headers();
  if (kind === "delegation") headers.set("X-Vantage-Agent-Delegation", "agent");
  else headers.set("Authorization", `Bearer ${kind === "oauth" ? await issueToken("owner") : "vntg_test"}`);
  const core = vi.fn(async () => Response.json({ is_account_owner: true, workspaces: [] }));
  vi.stubGlobal("fetch", core);
  const client = new Client({ name: "policy", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("https://mcp.example/mcp"), {
    fetch: async (input, init) => provider.fetch(new Request(input, init), env, executionContext()),
    requestInit: { headers },
  });
  try {
    await client.connect(transport);
    // Direct invocation must fail even without listing first.
    for (const call of restrictedCalls) await expect(client.callTool(call)).rejects.toMatchObject({ code: -32602 });
    expect(core).not.toHaveBeenCalled();
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const call of restrictedCalls) expect(names).not.toContain(call.name);
    expect(names).toContain("list-billing-rules");
    expect(names).toContain("list-custom-calculations");
    expect(names).toContain(folder.name);
    expect(names).toContain(getCanvas.name);
    await expect(client.callTool(getCanvas)).resolves.toMatchObject({ isError: false });
    await expect(client.callTool(folder)).resolves.toMatchObject({ isError: false });

    env.MCP_READ_ONLY = true;
    core.mockClear();
    await expect(client.callTool(folder)).rejects.toMatchObject({ code: -32602 });
    // A detail GET would touch even a stale Canvas and reactivate scheduled refresh.
    await expect(client.callTool(getCanvas)).rejects.toMatchObject({ code: -32602 });
    expect(core).not.toHaveBeenCalled();
    // Even an incorrectly annotated tool cannot send a write to Core.
    const annotations = getRegisteredTool(folder.name)!.annotations;
    const original = annotations.readOnly;
    try {
      annotations.readOnly = true;
      const result = await client.callTool(folder);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("This connection is read-only.");
      expect(core).not.toHaveBeenCalled();
    } finally {
      annotations.readOnly = original;
    }
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.map((tool) => tool.name)).not.toContain(getCanvas.name);
    expect(tools.map((tool) => tool.name)).toContain("list-canvases");
    await expect(client.callTool({ name: "list-canvases", arguments: {} })).resolves.toMatchObject({ isError: false });
    await expect(client.callTool({ name: "get-myself", arguments: {} })).resolves.toMatchObject({ isError: false });
  } finally {
    await client.close();
  }
});

it("rejects old access tokens and preserves read-only OAuth consent after the switch is off", async () => {
  const { env, provider, issueToken } = authFixture();
  const core = vi.fn();
  vi.stubGlobal("fetch", core);
  const call = (token: string, params: typeof folder | typeof getCanvas = folder) =>
    provider.fetch(
      new Request("https://mcp.example/mcp", {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params,
        }),
      }),
      env,
      executionContext()
    );
  const legacy = await call(await issueToken("legacy", { legacy: true }));
  expect(legacy.status).toBe(401);
  expect(legacy.headers.get("WWW-Authenticate")).toContain("invalid_token");
  const token = await issueToken("limited", { readOnly: true });
  const limited = await call(token);
  expect(await limited.text()).toContain("-32602");
  const canvas = await call(token, getCanvas);
  expect(await canvas.text()).toContain("-32602");
  expect(core).not.toHaveBeenCalled();
});

it.each(["staging", "production"])("keeps %s read-only at rollout", (env) => {
  const config = unstable_readConfig({ config: "wrangler.jsonc", env }, { hideWarnings: true });
  expect(config.vars.MCP_READ_ONLY).toBe(true);
});
