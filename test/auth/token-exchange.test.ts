import { GrantType, OAuthError, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { afterEach, describe, expect, it, vi } from "vitest";

import { tokenExchangeCallback } from "../../src/auth/token-exchange";

const auth0Env = {
  AUTH0_CLIENT_ID: "client-id",
  AUTH0_CLIENT_SECRET: "client-secret",
  AUTH0_DOMAIN: "auth0.example",
};

function refreshOptions(refreshToken?: string): TokenExchangeCallbackOptions<typeof auth0Env> {
  return {
    clientId: "mcp-client",
    subjectClientId: "mcp-client",
    resource: "https://mcp.example/mcp",
    env: auth0Env,
    grantId: "affected-grant",
    grantType: GrantType.REFRESH_TOKEN,
    props: {
      claims: { sub: "user-1" },
      tokenSet: {
        accessToken: "old-access-token",
        accessTokenTTL: 3600,
        idToken: "old-id-token",
        refreshToken,
      },
    },
    requestedScope: [],
    scope: [],
    userId: "user-1",
  };
}

function mockAuth0(refreshResponse: Response | Error) {
  const fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/.well-known/openid-configuration") {
      return Response.json({
        issuer: "https://auth0.example/",
        authorization_endpoint: "https://auth0.example/authorize",
        token_endpoint: "https://auth0.example/oauth/token",
      });
    }
    if (url.pathname === "/oauth/token") {
      if (refreshResponse instanceof Error) throw refreshResponse;
      return refreshResponse;
    }
    throw new Error(`Unexpected Auth0 request: ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("tokenExchangeCallback refresh failures", () => {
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

  it("preserves claims and the previous ID token when a successful refresh omits an ID token", async () => {
    mockAuth0(Response.json({ access_token: "new-access-token", token_type: "Bearer", expires_in: 1800 }));

    await expect(tokenExchangeCallback(refreshOptions("valid-token"))).resolves.toMatchObject({
      accessTokenTTL: 1800,
      newProps: {
        claims: { sub: "user-1" },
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
