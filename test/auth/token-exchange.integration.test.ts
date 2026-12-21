import OAuthProvider, { getOAuthApi, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import * as oauth from "oauth4webapi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tokenExchangeCallback } from "../../src/auth/token-exchange";
import { OAUTH_POLICY } from "../../src/auth/types";
import type { AppEnv } from "../../src/env";

const auth0Env = {
  AUTH0_CLIENT_ID: "client-id",
  AUTH0_CLIENT_SECRET: "client-secret",
  AUTH0_DOMAIN: "auth0.example",
  VANTAGE_API_HOST: "https://core.example",
  OTEL_TRACES_SAMPLE_RATE: "0",
};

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

describe("OAuth refresh endpoint", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function fixture(refreshToken?: string) {
    const env = { ...auth0Env, OAUTH_KV: makeKv() } as unknown as AppEnv;
    const handler = { fetch: async () => new Response("ok") };
    const providerOptions: OAuthProviderOptions<typeof env> = {
      apiHandler: handler,
      apiRoute: "/mcp",
      resourceMetadata: { resource: "https://mcp.example/mcp" },
      authorizeEndpoint: "/authorize",
      defaultHandler: handler,
      tokenEndpoint: "/token",
      tokenExchangeCallback,
    };
    const provider = new OAuthProvider(providerOptions);
    const helpers = getOAuthApi(providerOptions, env);
    const client = await helpers.createClient({
      redirectUris: ["http://localhost/callback"],
      tokenEndpointAuthMethod: "none",
    });
    const verifier = "v".repeat(43);
    const request = {
      clientId: client.clientId,
      codeChallenge: await oauth.calculatePKCECodeChallenge(verifier),
      codeChallengeMethod: "S256",
      redirectUri: "http://localhost/callback",
      responseType: "code",
      scope: [],
      state: "test-state",
    };
    const props = {
      authKind: OAUTH_POLICY,
      claims: { sub: "user-1", email: "member@example.com", email_verified: true },
      tokenSet: { accessToken: "auth0-access", accessTokenTTL: 3600, refreshToken },
    };
    const authorize = async () => {
      const { redirectTo } = await helpers.completeAuthorization({
        metadata: {},
        props,
        request,
        revokeExistingGrants: false,
        scope: [],
        userId: "user-1",
      });
      return new URL(redirectTo).searchParams.get("code")!;
    };
    const postToken = async (params: Record<string, string>) =>
      provider.fetch(
        new Request("https://mcp.example/token", {
          body: new URLSearchParams({ client_id: client.clientId, ...params }),
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          method: "POST",
        }),
        env
      );

    const exchangeCode = (code: string) =>
      postToken({
        code,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: request.redirectUri,
      });
    const refresh = (refresh_token: string) => postToken({ grant_type: "refresh_token", refresh_token });
    return { authorize, exchangeCode, refresh, helpers };
  }

  it("returns invalid_grant, revokes one grant, and allows a new authorization", async () => {
    const { authorize, exchangeCode, refresh, helpers } = await fixture();
    const code = await authorize();
    const otherCode = await authorize();
    expect((await helpers.listUserGrants("user-1")).items).toHaveLength(2);

    const codeResponse = await exchangeCode(code);
    expect(codeResponse.status).toBe(200);
    const { refresh_token: refreshToken } = (await codeResponse.json()) as { refresh_token: string };

    const refreshResponse = await refresh(refreshToken);
    expect(refreshResponse.status).toBe(400);
    expect(await refreshResponse.json()).toMatchObject({ error: "invalid_grant" });
    expect((await helpers.listUserGrants("user-1")).items).toHaveLength(1);
    expect((await exchangeCode(otherCode)).status).toBe(200);
  });

  // Model single-use upstream credentials with no rotation overlap.
  function rotatingAuth0(failAt: "/userinfo" | "/v2/me", failures: number) {
    const exchanges: string[] = [];
    const checks: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === "/.well-known/openid-configuration") {
        return Response.json({
          issuer: "https://auth0.example/",
          userinfo_endpoint: "https://auth0.example/userinfo",
          token_endpoint: "https://auth0.example/oauth/token",
        });
      }
      if (url.pathname === "/oauth/token") {
        const supplied = new URLSearchParams(String(init.body)).get("refresh_token")!;
        exchanges.push(supplied);
        if (supplied !== `refresh-${exchanges.length - 1}`) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        return Response.json({
          access_token: `access-${exchanges.length}`,
          refresh_token: `refresh-${exchanges.length}`,
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      const bearer = new Headers(init.headers).get("authorization");
      checks.push(`${url.pathname} ${bearer}`);
      if (url.pathname === failAt && failures-- > 0) return new Response(null, { status: 503 });
      if (url.pathname === "/userinfo")
        return Response.json({ sub: "user-1", email: "member@example.com", email_verified: true });
      if (url.href === "https://core.example/v2/me") return Response.json({ workspaces: [], is_account_owner: false });
      throw new Error("Unexpected outbound request");
    });
    return { exchanges, checks };
  }

  it.each(["/userinfo", "/v2/me"] as const)(
    "retries %s after rotation and uses the replacement on the next refresh",
    async (path) => {
      const { authorize, exchangeCode, refresh, helpers } = await fixture("refresh-0");
      const { exchanges, checks } = rotatingAuth0(path, 1);
      const code = await exchangeCode(await authorize());
      const original = (await code.json()) as { refresh_token: string };
      const first = await refresh(original.refresh_token);
      expect(first.status).toBe(200);
      const rotated = (await first.json()) as { refresh_token: string };
      expect(rotated.refresh_token).not.toBe(original.refresh_token);
      expect(checks.filter((check) => check === `${path} Bearer access-1`)).toHaveLength(2);
      expect((await refresh(rotated.refresh_token)).status).toBe(200);
      expect(exchanges).toEqual(["refresh-0", "refresh-1"]);
      expect(checks).toContain("/v2/me Bearer access-2");
      expect((await helpers.listUserGrants("user-1")).items).toHaveLength(1);
    }
  );

  it("requires reconnection if verification stays unavailable after upstream rotation", async () => {
    const { authorize, exchangeCode, refresh, helpers } = await fixture("refresh-0");
    const { exchanges, checks } = rotatingAuth0("/userinfo", 2);
    const code = await exchangeCode(await authorize());
    const { refresh_token } = (await code.json()) as { refresh_token: string };
    const failed = await refresh(refresh_token);
    expect(await failed.json()).toMatchObject({ error: "invalid_grant" });
    expect((await helpers.listUserGrants("user-1")).items).toHaveLength(0);
    expect((await refresh(refresh_token)).status).toBe(400);
    expect(exchanges).toEqual(["refresh-0"]);
    expect(checks).toEqual(["/userinfo Bearer access-1", "/userinfo Bearer access-1"]);
  });
});
