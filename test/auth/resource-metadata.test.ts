import OAuthProvider, { getOAuthApi, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import * as oauth from "oauth4webapi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderConsentScreen } from "../../src/auth/consent-screen";
import { resourceMetadataOptions } from "../../src/auth/resource-metadata";

function makeProvider(callbackUrl = "https://mcp.vantage.sh/callback") {
  const values = new Map<string, string>();
  const env = {
    OAUTH_KV: {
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
          keys: [...values.keys()].filter((name) => name.startsWith(options?.prefix ?? "")).map((name) => ({ name })),
          list_complete: true,
        };
      },
    },
  };
  const handler = { fetch: async () => new Response("ok") };
  const options: OAuthProviderOptions<typeof env> = {
    ...resourceMetadataOptions({ SELF_CALLBACK_URL: callbackUrl }),
    apiHandlers: { "/mcp": handler },
    authorizeEndpoint: "/authorize",
    clientRegistrationEndpoint: "/register",
    defaultHandler: handler,
    tokenEndpoint: "/token",
  };
  return { provider: new OAuthProvider(options), helpers: getOAuthApi(options, env), env, values };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("canonical protected resource metadata", () => {
  it.each([
    ["http://localhost:8787/callback", "http://localhost:8787"],
    ["https://hosted-mcp-staging.vantage.sh/callback", "https://hosted-mcp-staging.vantage.sh"],
    ["https://mcp.vantage.sh/callback", "https://mcp.vantage.sh"],
  ])("publishes the configured resource for %s", async (callbackUrl, origin) => {
    const { provider, env } = makeProvider(callbackUrl);
    const response = await provider.fetch(new Request(`${origin}/.well-known/oauth-protected-resource/mcp`), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      resource_name: "Vantage Hosted MCP Server",
    });
  });

  it("keeps CIMD disabled for local HTTP without disabling canonical metadata", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { helpers } = makeProvider("http://localhost:8787/callback");
    expect(await helpers.lookupClient("https://client.example/metadata.json")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retains DCR and requires the exact canonical resource", async () => {
    const { provider, helpers, env } = makeProvider();
    const registration = await provider.fetch(
      new Request("https://mcp.vantage.sh/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "DCR client",
          redirect_uris: ["http://localhost/callback"],
          token_endpoint_auth_method: "none",
        }),
      }),
      env
    );
    expect(registration.status).toBe(201);
    const { client_id: clientId } = (await registration.json()) as { client_id: string };
    const authUrl = (resource?: string) => {
      const url = new URL("https://mcp.vantage.sh/authorize");
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: "http://localhost/callback",
        response_type: "code",
        code_challenge: "v".repeat(43),
        code_challenge_method: "S256",
        ...(resource ? { resource } : {}),
      }).toString();
      return new Request(url);
    };
    const parsed = await helpers.parseAuthRequest(authUrl());
    expect(parsed.resource).toBe("https://mcp.vantage.sh/mcp");
    await expect(helpers.parseAuthRequest(authUrl("https://mcp.vantage.sh/sse"))).rejects.toMatchObject({
      code: "invalid_target",
    });
    await expect(helpers.parseAuthRequest(authUrl("https://hosted-mcp-prod.vantage.sh/mcp"))).rejects.toMatchObject({
      code: "invalid_target",
    });
  });
});

describe("CIMD provider integration", () => {
  const clientId = "https://client.example/metadata.json";
  const metadata = {
    client_id: clientId,
    client_name: "CIMD client",
    redirect_uris: ["http://localhost/callback"],
    token_endpoint_auth_method: "none",
  };
  function enablePublicFetch() {
    vi.stubGlobal("Cloudflare", { compatibilityFlags: { global_fetch_strictly_public: true } });
  }

  it("resolves valid metadata without creating a DCR record", async () => {
    enablePublicFetch();
    const fetch = vi.fn().mockResolvedValue(Response.json(metadata));
    vi.stubGlobal("fetch", fetch);
    const { helpers, values } = makeProvider();
    expect(await helpers.lookupClient(clientId)).toMatchObject({
      clientId,
      clientName: "CIMD client",
      redirectUris: ["http://localhost/callback"],
    });
    expect(fetch).toHaveBeenCalledWith(clientId, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    // The provider caches validated documents separately from registrations.
    expect([...values.keys()].some((key) => key.startsWith("client:"))).toBe(false);
  });

  it.each([
    { ...metadata, client_id: "https://other.example/metadata.json" },
    { ...metadata, redirect_uris: [] },
    { ...metadata, client_secret: "not-allowed" },
  ])("rejects invalid metadata %#", async (document) => {
    enablePublicFetch();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(document)));
    await expect(makeProvider().helpers.lookupClient(clientId)).rejects.toThrow();
  });

  it("does not fetch CIMD without the public-fetch runtime flag", async () => {
    vi.stubGlobal("Cloudflare", { compatibilityFlags: {} });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(makeProvider().helpers.lookupClient(clientId)).rejects.toThrow("global_fetch_strictly_public");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("propagates a public-fetch rejection", async () => {
    enablePublicFetch();
    const fetch = vi.fn().mockRejectedValue(new TypeError("public fetch blocked private address"));
    vi.stubGlobal("fetch", fetch);
    await expect(makeProvider().helpers.lookupClient("https://private.example/metadata.json")).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it("shows the CIMD identity domain with escaped client text", async () => {
  const html = await renderConsentScreen({
    readOnly: false,
    clientId: "https://client.example:8443/metadata.json",
    clientName: "<script>fake</script>",
    clientLogo: "",
    clientUri: "",
    redirectUri: "http://localhost/callback",
    redirectHost: "localhost",
    isRecognisedClient: false,
    isLoopbackRedirect: true,
    claimsKnownClient: false,
    transactionState: "state",
    consentToken: "token",
  }).toString();
  expect(html).toContain("Client ID domain: <strong>client.example:8443</strong>");
  expect(html).toContain("Local application");
  expect(html).not.toContain("<script>fake</script>");
  expect(html).toContain("&lt;script&gt;fake&lt;/script&gt;");
});

describe("canonical audience migration", () => {
  it.each([undefined, "https://mcp.vantage.sh/sse", "https://mcp.vantage.sh/mcp"])(
    "handles an existing grant for %s",
    async (resource) => {
      const canonical = makeProvider();
      const client = await canonical.helpers.createClient({
        redirectUris: ["http://localhost/callback"],
        tokenEndpointAuthMethod: "none",
      });
      const verifier = "v".repeat(43);
      const request = {
        clientId: client.clientId,
        redirectUri: "http://localhost/callback",
        responseType: "code",
        scope: [],
        state: "state",
        codeChallenge: await oauth.calculatePKCECodeChallenge(verifier),
        codeChallengeMethod: "S256",
      };
      const { redirectTo } = await canonical.helpers.completeAuthorization({
        request,
        userId: "user",
        scope: [],
        metadata: {},
        props: { user: "user" },
      });
      const tokenRequest = (params: Record<string, string>) =>
        new Request("https://mcp.vantage.sh/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_id: client.clientId, ...params }),
        });
      const issued = await canonical.provider.fetch(
        tokenRequest({
          grant_type: "authorization_code",
          code: new URL(redirectTo).searchParams.get("code")!,
          code_verifier: verifier,
          redirect_uri: request.redirectUri,
        }),
        canonical.env
      );
      expect(issued.status, await issued.clone().text()).toBe(200);
      const token = (await issued.json()) as { access_token: string; refresh_token: string };
      const call = (accessToken: string, origin = "https://mcp.vantage.sh") =>
        new Request(`${origin}/mcp`, { headers: { Authorization: `Bearer ${accessToken}` } });
      // Model the stored audiences of grants and access tokens issued before 1.x.
      for (const [key, value] of canonical.values) {
        if (key.startsWith("grant:")) canonical.values.set(key, JSON.stringify({ ...JSON.parse(value), resource }));
        if (key.startsWith("token:"))
          canonical.values.set(key, JSON.stringify({ ...JSON.parse(value), audience: resource }));
      }
      const retired = resource === "https://mcp.vantage.sh/sse";
      const current = await canonical.provider.fetch(call(token.access_token), canonical.env, {} as ExecutionContext);
      expect(current.status).toBe(retired ? 401 : 200);
      const refreshed = await canonical.provider.fetch(
        tokenRequest({ grant_type: "refresh_token", refresh_token: token.refresh_token }),
        canonical.env
      );
      if (retired) {
        expect(refreshed.status).toBe(400);
        expect(await refreshed.json()).toMatchObject({ error: "invalid_grant" });
      } else {
        expect(refreshed.status).toBe(200);
        const { access_token: accessToken } = (await refreshed.json()) as { access_token: string };
        expect((await canonical.provider.fetch(call(accessToken), canonical.env, {} as ExecutionContext)).status).toBe(
          200
        );
        expect(
          (
            await canonical.provider.fetch(
              call(accessToken, "https://hosted-mcp-prod.vantage.sh"),
              canonical.env,
              {} as ExecutionContext
            )
          ).status
        ).toBe(401);
      }
    }
  );
});
