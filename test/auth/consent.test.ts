import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { setSignedCookie } from "hono/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmConsent } from "../../src/auth";
import { type Auth0AuthRequest, OAUTH_POLICY } from "../../src/auth/types";
import type { AppEnv } from "../../src/env";

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@cloudflare/workers-oauth-provider", () => ({ AuthorizationError: class extends Error {} }));

const TRANSACTION_STATE = "txn-state";
const CONSENT_TOKEN = "consent-token";
const AUTH_SECRET = "test-secret";

function authRequest(redirectUri: string, clientId = "client-id"): Auth0AuthRequest {
  return {
    policy: OAUTH_POLICY,
    codeChallenge: "challenge",
    codeVerifier: "verifier",
    consentToken: CONSENT_TOKEN,
    mcpAuthRequest: {
      clientId,
      redirectUri,
      responseType: "code",
      scope: ["openid"],
      state: "client-state",
      issuer: "https://hosted-mcp-staging.vantage.sh",
    },
    nonce: "nonce",
    transactionState: TRANSACTION_STATE,
  };
}

async function signedCookie(payload: Auth0AuthRequest): Promise<string> {
  const app = new Hono();
  app.get("/", async (c) => {
    await setSignedCookie(c, `auth0_req_${TRANSACTION_STATE}`, btoa(JSON.stringify(payload)), AUTH_SECRET, {
      path: "/",
    });
    return c.text("ok");
  });
  const response = await app.request("http://localhost/");
  return (response.headers.get("set-cookie") ?? "").split(";")[0];
}

function consentEnv(provider: { lookupClient: ReturnType<typeof vi.fn> }) {
  return {
    AUTH0_DOMAIN: "login.example",
    AUTH0_CLIENT_ID: "mcp-client",
    AUTH0_CLIENT_SECRET: AUTH_SECRET,
    AUTH0_AUDIENCE: "https://core.example",
    AUTH0_SCOPE: "openid offline_access email",
    VANTAGE_API_HOST: "https://core.example",
    SELF_CALLBACK_URL: "https://hosted-mcp-staging.vantage.sh/callback",
    ENVIRONMENT: "staging",
    OAUTH_PROVIDER: provider,
  } as unknown as AppEnv & { OAUTH_PROVIDER: OAuthHelpers };
}

describe("SSO consent", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function approveSSO(coreResponse: Response) {
    const env = consentEnv({ lookupClient: vi.fn() });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ issuer: "https://login.example/" }))
      .mockResolvedValueOnce(coreResponse);
    vi.stubGlobal("fetch", fetchMock);
    const app = new Hono<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>();
    app.post("/authorize/consent", confirmConsent);
    app.onError((error, c) => c.text(error.message, 500));
    const response = await app.request(
      "/authorize/consent",
      {
        method: "POST",
        headers: { Cookie: await signedCookie(authRequest("https://app.example/callback")) },
        body: new URLSearchParams({
          consent_action: "approve-sso",
          consent_token: CONSENT_TOKEN,
          transaction_state: TRANSACTION_STATE,
          sso_email: "user+team@example.com",
        }),
      },
      env
    );
    return { response, fetchMock, env };
  }

  it("looks up the SSO connection and redirects to the configured Auth0 host with PKCE", async () => {
    const { response, fetchMock, env } = await approveSSO(
      Response.json({ location: "https://tenant.example/authorize?connection=team&state=upstream" })
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, options] = fetchMock.mock.calls[1];
    const lookup = new URL(url);
    expect(lookup.origin + lookup.pathname).toBe("https://core.example/internal/email_identity_provider");
    expect(options?.method ?? "GET").toBe("GET");
    expect(options?.cache).toBeUndefined();
    expect(Object.fromEntries(lookup.searchParams)).toEqual({
      email: "user+team@example.com",
      callback_url: env.SELF_CALLBACK_URL,
      scope: env.AUTH0_SCOPE,
    });
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location")!);
    expect(redirect.origin + redirect.pathname).toBe("https://login.example/authorize");
    expect(Object.fromEntries(redirect.searchParams)).toMatchObject({
      connection: "team",
      state: TRANSACTION_STATE,
      redirect_uri: env.SELF_CALLBACK_URL,
      code_challenge: "challenge",
      code_challenge_method: "S256",
    });
  });

  it.each([
    [Response.json({ location: "https://tenant.example/authorize" }, { status: 400 }), "HTTP 400"],
    [Response.json({}), "No location"],
    [Response.json({ location: 42 }), "No location"],
  ] as const)("does not redirect on a failed or invalid lookup (%#)", async (result, message) => {
    const { response } = await approveSSO(result);
    expect(response.status).toBe(500);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toContain(message);
  });
});

async function deny(redirectUri: string, registeredUris: string[], cookie = signedCookie(authRequest(redirectUri))) {
  const provider = {
    lookupClient: vi.fn().mockResolvedValue({
      clientId: "client-id",
      clientName: "Example",
      redirectUris: registeredUris,
    }),
  };
  const app = new Hono<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>();
  app.post("/authorize/consent", confirmConsent);
  const body = new URLSearchParams({
    consent_action: "deny",
    consent_token: CONSENT_TOKEN,
    transaction_state: TRANSACTION_STATE,
  });
  const response = await app.request(
    "https://hosted-mcp-staging.vantage.sh/authorize/consent",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: await cookie,
      },
      body,
    },
    consentEnv(provider)
  );
  return { provider, response };
}

describe("consent denial redirect", () => {
  it("redirects a registered client back to its own URI with the OAuth error", async () => {
    const { provider, response } = await deny("https://app.example/callback", ["https://app.example/callback"]);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin).toBe("https://app.example");
    expect(location.pathname).toBe("/callback");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("error_description")).toBe("User denied the request");
    expect(location.searchParams.get("state")).toBe("client-state");
    expect(location.searchParams.get("iss")).toBe("https://hosted-mcp-staging.vantage.sh");
    expect(provider.lookupClient).toHaveBeenCalledWith("client-id");
  });

  it("encodes a hostile state value without changing the registered host", async () => {
    const payload = authRequest("https://app.example/callback");
    payload.mcpAuthRequest.state = "abc\r\nhttps://evil.example";
    const { response } = await deny(
      "https://app.example/callback",
      ["https://app.example/callback"],
      signedCookie(payload)
    );
    const location = response.headers.get("location") ?? "";
    expect(new URL(location).hostname).toBe("app.example");
    expect(location).not.toMatch(/[\r\n]/);
    expect(new URL(location).searchParams.get("state")).toBe("abc\r\nhttps://evil.example");
  });

  it("does not follow a cookie rewritten to a different registered client", async () => {
    const honest = await signedCookie(authRequest("https://app.example/callback"));
    const eq = honest.indexOf("=");
    const value = decodeURIComponent(honest.slice(eq + 1));
    const dot = value.lastIndexOf(".");
    const forgedPayload = authRequest("https://evil.example/phish", "attacker-client");
    const forged = `${honest.slice(0, eq)}=${encodeURIComponent(`${btoa(JSON.stringify(forgedPayload))}.${value.slice(dot + 1)}`)}`;
    const { provider, response } = await deny(
      "https://evil.example/phish",
      ["https://evil.example/phish"],
      Promise.resolve(forged)
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toBe("Invalid or expired transaction");
    expect(provider.lookupClient).not.toHaveBeenCalled();
  });

  it("follows a loopback client to the port it is listening on", async () => {
    const { response } = await deny("http://127.0.0.1:4312/callback", ["http://127.0.0.1/callback"]);
    const location = new URL(response.headers.get("location") ?? "");
    expect(response.status).toBe(302);
    expect(location.origin).toBe("http://127.0.0.1:4312");
    expect(location.pathname).toBe("/callback");
    expect(location.searchParams.get("error")).toBe("access_denied");
  });

  it.each([
    "https://evil.example/phish",
    "https://app.example.evil.example/callback",
    "https://app.example@evil.example/callback",
    "javascript:alert(1)",
    "https://app.example/callback.evil",
  ])("does not redirect a tampered cookie to %s", async (redirectUri) => {
    const { response } = await deny(redirectUri, ["https://app.example/callback"]);
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toBe("Invalid redirect URI");
  });

  it("does not redirect when the client no longer exists", async () => {
    const provider = { lookupClient: vi.fn().mockResolvedValue(null) };
    const app = new Hono<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>();
    app.post("/authorize/consent", confirmConsent);
    const response = await app.request(
      "https://hosted-mcp-staging.vantage.sh/authorize/consent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: await signedCookie(authRequest("https://app.example/callback")),
        },
        body: new URLSearchParams({
          consent_action: "deny",
          consent_token: CONSENT_TOKEN,
          transaction_state: TRANSACTION_STATE,
        }),
      },
      consentEnv(provider)
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
  });
});
