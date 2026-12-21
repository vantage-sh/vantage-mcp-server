import { GrantType, OAuthError, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";

import { tokenExchangeCallback } from "../../src/auth/token-exchange";
import { OAUTH_POLICY } from "../../src/auth/types";
import type { AppEnv } from "../../src/env";

const verified = { sub: "user-1", email: "member@example.com", email_verified: true };
const enterprise = { sub: "samlp|corp|member" };
const unverifiedEnterprise = { ...enterprise, email: verified.email, email_verified: false };
const auth0Env = {
  MCP_VERIFICATION_TOKEN: "worker-token",
  AUTH0_CLIENT_ID: "client-id",
  AUTH0_CLIENT_SECRET: "client-secret",
  AUTH0_DOMAIN: "auth0.example",
  VANTAGE_API_HOST: "https://core.example",
  OTEL_TRACES_SAMPLE_RATE: "0",
} as unknown as AppEnv;

function refreshOptions(
  refreshToken?: string,
  claims: { sub: string } = verified
): TokenExchangeCallbackOptions<typeof auth0Env> {
  return {
    clientId: "mcp-client",
    subjectClientId: "mcp-client",
    resource: "https://mcp.example/mcp",
    env: auth0Env,
    grantId: "affected-grant",
    grantType: GrantType.REFRESH_TOKEN,
    props: {
      authKind: OAUTH_POLICY,
      claims,
      tokenSet: {
        accessToken: "old-access-token",
        accessTokenTTL: 3600,
        idToken: "old-id-token",
        refreshToken,
      },
    },
    requestedScope: [],
    scope: [],
    userId: claims.sub,
  };
}

function mockAuth0(refreshResponse: Response | Error, userInfo = Response.json(verified), core = Response.json({})) {
  const fetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href === "https://core.example/v2/me") return core;
    if (url.pathname === "/.well-known/openid-configuration") {
      return Response.json({
        issuer: "https://auth0.example/",
        userinfo_endpoint: "https://auth0.example/userinfo",
        authorization_endpoint: "https://auth0.example/authorize",
        token_endpoint: "https://auth0.example/oauth/token",
      });
    }
    if (url.pathname === "/userinfo") return userInfo;
    if (url.pathname === "/oauth/token") {
      if (refreshResponse instanceof Error) throw refreshResponse;
      return refreshResponse;
    }
    throw new Error(`Unexpected Auth0 request: ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

async function signedIdToken(claims: { sub: string }) {
  const { privateKey } = await generateKeyPair("RS256");
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer("https://auth0.example/")
    .setAudience(auth0Env.AUTH0_CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("tokenExchangeCallback", () => {
  it("preserves the authorization code access token lifetime", async () => {
    const options = refreshOptions("valid-token");
    options.grantType = GrantType.AUTHORIZATION_CODE;

    await expect(tokenExchangeCallback(options)).resolves.toMatchObject({
      accessTokenTTL: 3600,
      newProps: options.props,
    });
  });

  it("returns invalid_grant when the Auth0 token is missing", async () => {
    const failure = tokenExchangeCallback(refreshOptions());
    await expect(failure).rejects.toBeInstanceOf(OAuthError);
    await expect(failure).rejects.toMatchObject({
      code: "invalid_grant",
      statusCode: 400,
    } satisfies Partial<OAuthError>);
  });

  it("returns invalid_grant when Auth0 rejects a revoked refresh token", async () => {
    const fetch = mockAuth0(
      Response.json({ error: "invalid_grant", error_description: "Refresh token revoked" }, { status: 403 })
    );

    const failure = tokenExchangeCallback(refreshOptions("revoked-token"));
    await expect(failure).rejects.toBeInstanceOf(OAuthError);
    await expect(failure).rejects.toMatchObject({
      code: "invalid_grant",
      statusCode: 400,
    } satisfies Partial<OAuthError>);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the grant and returns temporarily_unavailable for an Auth0 outage", async () => {
    mockAuth0(new Response("Unavailable", { status: 503, headers: { "Retry-After": "30" } }));

    const failure = tokenExchangeCallback(refreshOptions("valid-token"));
    await expect(failure).rejects.toBeInstanceOf(OAuthError);
    await expect(failure).rejects.toMatchObject({
      code: "temporarily_unavailable",
      statusCode: 503,
      headers: { "Retry-After": "30" },
    } satisfies Partial<OAuthError>);
  });

  it("keeps the grant when the Auth0 request fails on the network", async () => {
    mockAuth0(new TypeError("network failure"));

    const failure = tokenExchangeCallback(refreshOptions("valid-token"));
    await expect(failure).rejects.toBeInstanceOf(OAuthError);
    await expect(failure).rejects.toMatchObject({
      code: "temporarily_unavailable",
      statusCode: 503,
    } satisfies Partial<OAuthError>);
  });

  it("does not revoke the grant for an Auth0 client configuration error", async () => {
    mockAuth0(Response.json({ error: "invalid_client" }, { status: 401 }));

    await expect(tokenExchangeCallback(refreshOptions("valid-token"))).rejects.toMatchObject({
      error: "invalid_client",
    });
  });

  it.each([GrantType.AUTHORIZATION_CODE, GrantType.REFRESH_TOKEN])(
    "rejects a legacy grant before %s",
    async (grantType) => {
      const options = refreshOptions("valid-token");
      options.grantType = grantType;
      const fetch = mockAuth0(new Response());
      for (const authKind of [undefined, "oauth-v2"]) {
        options.props.authKind = authKind;
        await expect(tokenExchangeCallback(options)).rejects.toMatchObject({ code: "invalid_grant" });
      }
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it.each([
    { ...verified, sub: "other" },
    { ...verified, email_verified: false },
    { ...verified, email_verified: "true" },
    { ...verified, email: "other@example.com" },
    { sub: "user-1" },
  ])("requires fresh matching UserInfo when refresh omits an ID token (%j)", async (info) => {
    mockAuth0(Response.json({ access_token: "fresh", token_type: "Bearer" }), Response.json(info));
    await expect(tokenExchangeCallback(refreshOptions("valid-token"))).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("rejects a grant whose user does not match its subject", async () => {
    const options = refreshOptions("valid-token");
    options.userId = "other";
    const fetch = mockAuth0(new Response());
    await expect(tokenExchangeCallback(options)).rejects.toMatchObject({ code: "invalid_grant" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { granted: verified, claims: verified, allowed: true },
    { granted: verified, claims: { ...verified, sub: "changed" }, allowed: false },
    { granted: verified, claims: { ...verified, email_verified: false }, allowed: false },
    { granted: verified, claims: { ...verified, email: "changed@example.com" }, allowed: false },
    { granted: { ...unverifiedEnterprise, email_verified: true }, claims: unverifiedEnterprise, allowed: false },
    { granted: unverifiedEnterprise, claims: unverifiedEnterprise, allowed: true },
    { granted: unverifiedEnterprise, claims: { ...unverifiedEnterprise, email_verified: true }, allowed: false },
    { granted: unverifiedEnterprise, claims: { ...unverifiedEnterprise, sub: "samlp|corp|other" }, allowed: false },
    { granted: unverifiedEnterprise, claims: { ...unverifiedEnterprise, email: "other@example.com" }, allowed: false },
    {
      granted: { ...enterprise, email: verified.email },
      claims: { ...enterprise, email: verified.email },
      allowed: true,
    },
    { granted: enterprise, claims: enterprise, allowed: true },
    { granted: enterprise, claims: { sub: "samlp|corp|other" }, allowed: false },
    { granted: enterprise, claims: { ...verified, sub: enterprise.sub }, allowed: false },
  ])("checks refreshed ID tokens without UserInfo ($claims)", async ({ granted, claims, allowed }) => {
    const idToken = await signedIdToken(claims);
    const fetch = mockAuth0(
      Response.json({ access_token: "fresh", token_type: "Bearer", id_token: idToken }),
      new Response(null, { status: 401 })
    );
    const exchange = tokenExchangeCallback(refreshOptions("valid-token", granted));
    if (allowed) {
      await expect(exchange).resolves.toMatchObject({
        newProps: { claims: granted, authKind: OAUTH_POLICY, tokenSet: { accessToken: "fresh", idToken } },
      });
      const [url, init] = fetch.mock.calls[2];
      expect(String(url)).toBe("https://core.example/v2/me");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer fresh");
      expect(headers.get("X-Vantage-MCP-Token")).toBe("worker-token");
      expect(headers.get("user-agent")).toMatch(/^vantage-mcp-server\//);
    } else {
      await expect(exchange).rejects.toMatchObject({ code: "invalid_grant" });
    }
    expect(fetch).toHaveBeenCalledTimes(allowed ? 3 : 2);
  });

  it.each([verified, enterprise, unverifiedEnterprise])(
    "rejects a matching ID token when Core refuses the new bearer ($sub)",
    async (claims) => {
      mockAuth0(
        Response.json({ access_token: "fresh", token_type: "Bearer", id_token: await signedIdToken(claims) }),
        Response.json(claims),
        new Response(null, { status: 401 })
      );
      await expect(tokenExchangeCallback(refreshOptions("valid-token", claims))).rejects.toMatchObject({
        code: "invalid_grant",
      });
    }
  );

  it("leaves a non-rotated grant retryable when Core is unavailable", async () => {
    mockAuth0(
      Response.json({ access_token: "fresh", token_type: "Bearer" }),
      Response.json(verified),
      new Response(null, { status: 503 })
    );
    await expect(tokenExchangeCallback(refreshOptions("valid-token"))).rejects.toMatchObject({
      code: "temporarily_unavailable",
      statusCode: 503,
    });
  });

  it("respects a backoff response after rotation without replaying either request", async () => {
    const fetch = mockAuth0(
      Response.json({ access_token: "fresh", refresh_token: "replacement", token_type: "Bearer" }),
      new Response(null, { status: 503, headers: { "Retry-After": "30" } })
    );
    await expect(tokenExchangeCallback(refreshOptions("valid-token"))).rejects.toMatchObject({ code: "invalid_grant" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("requires matching UserInfo when an enterprise refresh omits the ID token", async () => {
    const claims = unverifiedEnterprise;
    const tokens = { access_token: "fresh", token_type: "Bearer" };
    mockAuth0(Response.json(tokens), Response.json(claims));
    await expect(tokenExchangeCallback(refreshOptions("valid-token", claims))).resolves.toMatchObject({
      newProps: { claims, tokenSet: { accessToken: "fresh" } },
    });

    for (const info of [Response.json({ ...claims, email_verified: true }), new Response(null, { status: 401 })]) {
      mockAuth0(Response.json(tokens), info);
      await expect(tokenExchangeCallback(refreshOptions("valid-token", claims))).rejects.toMatchObject({
        code: "invalid_grant",
      });
    }
  });

  it("requires fresh UserInfo for a subject-only grant when refresh omits the ID token", async () => {
    const tokens = { access_token: "fresh", token_type: "Bearer" };
    mockAuth0(Response.json(tokens), new Response(null, { status: 401 }));
    await expect(tokenExchangeCallback(refreshOptions("valid-token", enterprise))).rejects.toMatchObject({
      code: "invalid_grant",
    });

    mockAuth0(Response.json(tokens), Response.json(enterprise));
    await expect(tokenExchangeCallback(refreshOptions("valid-token", enterprise))).resolves.toMatchObject({
      newProps: { claims: enterprise, tokenSet: { accessToken: "fresh" } },
    });
  });

  it("fails closed without revoking on a temporary UserInfo error", async () => {
    mockAuth0(Response.json({ access_token: "fresh", token_type: "Bearer" }), new Response(null, { status: 503 }));
    await expect(tokenExchangeCallback(refreshOptions("valid-token"))).rejects.toMatchObject({
      code: "temporarily_unavailable",
    });
  });

  it("preserves claims only after UserInfo confirms a refresh without an ID token", async () => {
    mockAuth0(Response.json({ access_token: "new-access-token", token_type: "Bearer", expires_in: 1800 }));

    await expect(tokenExchangeCallback(refreshOptions("valid-token"))).resolves.toMatchObject({
      accessTokenTTL: 1800,
      newProps: {
        claims: verified,
        authKind: OAUTH_POLICY,
        tokenSet: {
          accessToken: "new-access-token",
          accessTokenTTL: 1800,
          idToken: "old-id-token",
          refreshToken: "valid-token",
        },
      },
    });
  });
});
