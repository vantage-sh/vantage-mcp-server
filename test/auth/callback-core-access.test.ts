import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import * as oauth from "oauth4webapi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callback } from "../../src/auth";
import { type Auth0AuthRequest, OAUTH_POLICY } from "../../src/auth/types";
import type { AppEnv } from "../../src/env";

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@cloudflare/workers-oauth-provider", () => ({ AuthorizationError: class extends Error {} }));
vi.mock("../../src/auth/oidc", () => ({ getOidcConfig: vi.fn(async () => ({})) }));
vi.mock("oauth4webapi", () => ({
  validateAuthResponse: vi.fn(() => new URLSearchParams()),
  authorizationCodeGrantRequest: vi.fn(async () => new Response()),
  processAuthorizationCodeResponse: vi.fn(async () => ({
    access_token: "auth0-access-token",
    expires_in: 3600,
    id_token: "id-token",
    refresh_token: "refresh-token",
  })),
  getValidatedIdTokenClaims: vi.fn(() => ({
    sub: "google-oauth2|123",
    email: "someone@example.com",
    email_verified: true,
  })),
  userInfoRequest: vi.fn(async () => Response.json({ sub: "samlp|corp|member" })),
  processUserInfoResponse: vi.fn(async (_as, _client, _sub, response) => response.json()),
}));

const TRANSACTION_STATE = "txn-state";
const AUTH_SECRET = "test-secret";

const authRequest: Auth0AuthRequest = {
  policy: OAUTH_POLICY,
  codeChallenge: "challenge",
  codeVerifier: "verifier",
  consentToken: "consent-token",
  mcpAuthRequest: {
    clientId: "client-id",
    redirectUri: "https://app.example/callback",
    responseType: "code",
    scope: ["openid"],
    state: "client-state",
  },
  nonce: "nonce",
  transactionState: TRANSACTION_STATE,
};

async function signedCookie(request: Partial<Auth0AuthRequest>): Promise<string> {
  const app = new Hono();
  app.get("/", async (c) => {
    await setSignedCookie(c, `auth0_req_${TRANSACTION_STATE}`, btoa(JSON.stringify(request)), AUTH_SECRET, {
      path: "/",
    });
    return c.text("ok");
  });
  const response = await app.request("http://localhost/");
  return (response.headers.get("set-cookie") ?? "").split(";")[0];
}

async function runCallback(
  core: () => Promise<Response>,
  extraEnv: Partial<AppEnv> = {},
  request: Partial<Auth0AuthRequest> = authRequest
) {
  const fetchMock = vi.fn(core);
  vi.stubGlobal("fetch", fetchMock);
  const provider = {
    completeAuthorization: vi.fn(async () => ({ redirectTo: "https://app.example/callback?code=mcp-code" })),
    lookupClient: vi.fn(async () => ({ clientId: "client-id", redirectUris: ["https://app.example/callback"] })),
  };
  const app = new Hono<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>();
  app.get("/callback", callback);
  const response = await app.request(
    `https://mcp.example/callback?state=${TRANSACTION_STATE}&code=auth0-code`,
    { headers: { Cookie: await signedCookie(request) } },
    {
      AUTH0_CLIENT_ID: "auth0-client",
      AUTH0_CLIENT_SECRET: AUTH_SECRET,
      AUTH0_DOMAIN: "auth.example",
      VANTAGE_API_HOST: "https://core.example",
      VANTAGE_CONSOLE_URL: "https://console.example",
      ENVIRONMENT: "production",
      OTEL_TRACES_SAMPLE_RATE: "0",
      OAUTH_PROVIDER: provider,
      ...extraEnv,
    } as unknown as AppEnv & { OAUTH_PROVIDER: OAuthHelpers }
  );
  const location = response.headers.get("location");
  return { fetchMock, provider, response, location: location ? new URL(location) : null };
}

describe("OAuth callback Core access check", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(oauth.getValidatedIdTokenClaims).mockReset();
  });

  it("logs only safe Core response metadata on staging", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const requestId = "3177b713-c75f-4a91-9790-931edf5a682d";
    const { location } = await runCallback(
      async () =>
        new Response("private body", {
          status: 503,
          headers: { "x-request-id": requestId, "cf-ray": "private header", "retry-after": "60" },
        }),
      { ENVIRONMENT: "staging" }
    );
    expect(info.mock.calls).toEqual([
      [
        "Staging Core verification",
        {
          status: 503,
          elapsedMs: expect.any(Number),
          requestId,
          ray: null,
          retryAfter: true,
        },
      ],
    ]);
    expect(location?.searchParams.get("error")).toBe("temporarily_unavailable");
    expect(location?.href).not.toContain(requestId);
  });

  it("classifies a staging fetch failure without logging the raw error", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { location } = await runCallback(
      async () => {
        throw new TypeError("redirect to https://example.com/?code=private");
      },
      { ENVIRONMENT: "staging" }
    );
    expect(info.mock.calls).toEqual([
      ["Staging Core verification", { failure: "redirect", elapsedMs: expect.any(Number) }],
    ]);
    expect(location?.searchParams.get("error")).toBe("temporarily_unavailable");
  });

  it("does not emit staging diagnostics in production", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await runCallback(async () => new Response(null, { status: 503 }));
    expect(info).not.toHaveBeenCalledWith("Staging Core verification", expect.anything());
  });

  it("completes authorization when Core accepts the Auth0 token", async () => {
    const { fetchMock, provider, location } = await runCallback(async () => Response.json({ email: "x" }));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe("https://core.example/v2/me");
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer auth0-access-token");
    expect(headers.get("User-Agent")).toMatch(/^vantage-mcp-server\//);
    expect(provider.completeAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        props: expect.objectContaining({ authKind: OAUTH_POLICY }),
        userId: "google-oauth2|123",
      })
    );
    expect(location?.searchParams.get("code")).toBe("mcp-code");
  });

  it("rejects a pending login started under the previous consent policy", async () => {
    const { provider, fetchMock, response } = await runCallback(
      async () => Response.json({}),
      {},
      {
        ...authRequest,
        policy: undefined,
      }
    );
    expect(response.status).toBe(400);
    expect(provider.completeAuthorization).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects the login when Core refuses the Auth0 token, without naming the person", async () => {
    const { provider, response, location } = await runCallback(async () =>
      Response.json({ errors: ["Invalid Token"] }, { status: 401 })
    );

    expect(provider.completeAuthorization).not.toHaveBeenCalled();
    expect(response.status).toBe(302);
    expect(location?.origin).toBe("https://app.example");
    expect(location?.searchParams.get("error")).toBe("access_denied");
    const description = location?.searchParams.get("error_description");
    expect(description).toContain("https://console.example/auth.md");
    expect(description).not.toContain("someone@example.com");
    expect(location?.searchParams.get("state")).toBe("client-state");
  });

  it("points a refused staging login at the staging console and offers no signup", async () => {
    const { location } = await runCallback(async () => Response.json({ errors: ["Invalid Token"] }, { status: 401 }), {
      ENVIRONMENT: "staging",
      VANTAGE_CONSOLE_URL: "https://console-staging.example",
    } as Partial<AppEnv>);

    const description = location?.searchParams.get("error_description");
    expect(description).toContain("https://console-staging.example");
    expect(description).not.toContain("auth.md");
  });

  it("tells the person how to restore access when the account needs a plan", async () => {
    const { provider, location } = await runCallback(async () =>
      Response.json(
        {
          errors: ["Active subscription required for API access. Please subscribe to continue using the API."],
          billing_action: {
            type: "upgrade_plan",
            message: "This Account's subscription is inactive. An Account owner needs to renew it.",
            url: "https://console.example/settings/payment",
          },
        },
        { status: 402 }
      )
    );

    expect(provider.completeAuthorization).not.toHaveBeenCalled();
    expect(location?.searchParams.get("error")).toBe("access_denied");
    expect(location?.searchParams.get("error_description")).toBe(
      "This Account's subscription is inactive. An Account owner needs to renew it. Fix it at https://console.example/settings/payment. Then connect again."
    );
  });

  it("falls back to a generic plan message when a 402 has no billing action", async () => {
    const { location } = await runCallback(async () => Response.json({ errors: ["x"] }, { status: 402 }));

    expect(location?.searchParams.get("error")).toBe("access_denied");
    expect(location?.searchParams.get("error_description")).toBe(
      "This Vantage account needs an active plan. Then connect again."
    );
  });

  it.each([
    ["a Core server error", async () => Response.json({ errors: ["An unknown error occurred"] }, { status: 500 })],
    [
      "a failed Auth0 lookup in Core",
      async () =>
        Response.json({ errors: ["Authentication is temporarily unavailable. Try again shortly."] }, { status: 503 }),
    ],
    [
      "a network failure",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("reports %s as temporarily unavailable", async (_label, core) => {
    const { provider, location } = await runCallback(core);

    expect(provider.completeAuthorization).not.toHaveBeenCalled();
    expect(location?.searchParams.get("error")).toBe("temporarily_unavailable");
  });

  it.each([false, undefined, "true", 1])("denies email_verified=%j before contacting Core", async (value) => {
    vi.mocked(oauth.getValidatedIdTokenClaims).mockReturnValue({
      sub: "auth0|member",
      email: "private@example.com",
      email_verified: value,
    } as oauth.IDToken);
    const { fetchMock, provider, location } = await runCallback(async () => Response.json({}));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(provider.completeAuthorization).not.toHaveBeenCalled();
    expect(location?.searchParams.get("error")).toBe("access_denied");
    expect(location?.searchParams.get("state")).toBe("client-state");
    expect(location?.href).not.toContain("private");
  });

  it.each(["auth0|member", "unknown|member", ""])("denies a missing email for %s", async (sub) => {
    vi.mocked(oauth.getValidatedIdTokenClaims).mockReturnValue({ sub } as oauth.IDToken);
    const { fetchMock, provider } = await runCallback(async () => Response.json({}));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(provider.completeAuthorization).not.toHaveBeenCalled();
  });

  it.each([200, 401])("allows subject-only SSO only with Core approval (%s)", async (status) => {
    vi.mocked(oauth.getValidatedIdTokenClaims).mockReturnValue({ sub: "samlp|corp|member" } as oauth.IDToken);
    const { fetchMock, provider } = await runCallback(async () => Response.json({}, { status }));
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(provider.completeAuthorization).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it("rejects an email-bearing UserInfo response on the subject-only path", async () => {
    vi.mocked(oauth.getValidatedIdTokenClaims).mockReturnValue({ sub: "samlp|corp|member" } as oauth.IDToken);
    vi.mocked(oauth.userInfoRequest).mockResolvedValueOnce(
      Response.json({ sub: "samlp|corp|member", email: "other@example.com", email_verified: true })
    );
    const { fetchMock, location } = await runCallback(async () => Response.json({}));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(location?.searchParams.get("error")).toBe("access_denied");
  });

  it("checks Core even if the development override is set in production", async () => {
    const { fetchMock, provider } = await runCallback(async () => Response.json({}, { status: 401 }), {
      VANTAGE_MCP_TOKEN: "vntg_tkn_dev",
    } as Partial<AppEnv>);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(provider.completeAuthorization).not.toHaveBeenCalled();
  });
});
