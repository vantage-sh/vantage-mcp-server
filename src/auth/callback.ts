import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Context } from "hono";
import { getSignedCookie, setCookie } from "hono/cookie";
import * as oauth from "oauth4webapi";
import type { AppEnv } from "../env";
import { logger } from "../logger";
import { vantageUserAgent } from "../shared";
import { tracer } from "../tracing";
import { redirectWithOAuthError } from "./error-redirect";
import { verifyIdentity } from "./identity";
import { getOidcConfig } from "./oidc";
import { type Auth0AuthRequest, OAUTH_POLICY, type UserProps } from "./types";

/**
 * OAuth Callback Endpoint
 *
 * This route handles the callback from Auth0 after user authentication.
 * It exchanges the authorization code for tokens and completes the
 * authorization process.
 */
export async function callback(c: Context<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>) {
  // Parse the state parameter to extract transaction state and Auth0 state
  const stateParam = c.req.query("state") as string;
  if (!stateParam) {
    return c.text("Invalid state parameter", 400);
  }

  // Parse the Auth0 auth request from the transaction-specific cookie.
  const cookieName = `auth0_req_${stateParam}`;
  const auth0AuthRequestCookie = await getSignedCookie(c, c.env.AUTH0_CLIENT_SECRET, cookieName);
  if (!auth0AuthRequestCookie) {
    return c.text("Invalid transaction state or session expired", 400);
  }

  let auth0AuthRequest: Auth0AuthRequest;
  try {
    auth0AuthRequest = JSON.parse(atob(auth0AuthRequestCookie)) as Auth0AuthRequest;
  } catch {
    return c.text("Invalid transaction state or session expired", 400);
  }
  if (auth0AuthRequest.transactionState !== stateParam) {
    return c.text("Invalid transaction state or session expired", 400);
  }

  // Clear the transaction cookie as it's no longer needed
  setCookie(c, cookieName, "", {
    maxAge: 0,
    path: "/",
  });

  const { as, client, clientAuth } = await getOidcConfig({
    client_id: c.env.AUTH0_CLIENT_ID,
    client_secret: c.env.AUTH0_CLIENT_SECRET,
    issuer: `https://${c.env.AUTH0_DOMAIN}/`,
  });

  // Perform the Code Exchange
  const params = oauth.validateAuthResponse(as, client, new URL(c.req.url), auth0AuthRequest.transactionState);
  const response = await oauth.authorizationCodeGrantRequest(
    as,
    client,
    clientAuth,
    params,
    new URL("/callback", c.req.url).href,
    auth0AuthRequest.codeVerifier
  );

  // Process the response
  const result = await oauth.processAuthorizationCodeResponse(as, client, response, {
    expectedNonce: auth0AuthRequest.nonce,
    requireIdToken: true,
  });

  // Get the claims from the id_token
  const claims = oauth.getValidatedIdTokenClaims(result);
  const identity = await verifyIdentity(as, client, result.access_token, claims);
  if (identity === "unavailable") {
    return redirectWithOAuthError(
      c,
      auth0AuthRequest.mcpAuthRequest,
      "temporarily_unavailable",
      "Authentication is temporarily unavailable."
    );
  }
  if (!claims || identity !== "verified") {
    return redirectWithOAuthError(
      c,
      auth0AuthRequest.mcpAuthRequest,
      "access_denied",
      "Sign in with a verified email or your organization's single sign-on."
    );
  }

  // Auth0 accepts anyone who can sign in, but Core only accepts the token for a Vantage user with an
  // account and an MCP access token. Refuse here so the client never holds a grant every tool rejects.
  const refusal = await checkCoreAccess(c.env, result.access_token);
  if (refusal) {
    logger.withTags({ oauth_core_access: refusal.reason }).warn("OAuth login rejected by Vantage API");
    return redirectWithOAuthError(c, auth0AuthRequest.mcpAuthRequest, refusal.error, refusal.description);
  }

  // Complete the authorization
  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    metadata: {
      label: claims.name || claims.email || claims.sub,
    },
    props: {
      authKind: OAUTH_POLICY,
      // Relaxing the emergency switch must never expand an existing consent.
      readOnly: auth0AuthRequest.readOnly !== false || c.env.MCP_READ_ONLY !== false,
      claims,
      tokenSet: {
        accessToken: result.access_token,
        accessTokenTTL: result.expires_in,
        idToken: result.id_token,
        refreshToken: result.refresh_token,
      },
    } satisfies UserProps,
    request: auth0AuthRequest.mcpAuthRequest,
    revokeExistingGrants: false,
    scope: auth0AuthRequest.mcpAuthRequest.scope,
    userId: claims.sub!,
  });

  return Response.redirect(redirectTo);
}

type CoreRefusal = {
  reason: "denied" | "payment_required" | "unavailable";
  error: "access_denied" | "temporarily_unavailable";
  description: string;
};

const CORE_UNAVAILABLE: CoreRefusal = {
  reason: "unavailable",
  error: "temporarily_unavailable",
  description: "The Vantage API is temporarily unavailable. Try connecting again shortly.",
};

// Error descriptions travel in the client's redirect URL, so they never name the signed-in person.
async function checkCoreAccess(env: AppEnv, accessToken: string): Promise<CoreRefusal | undefined> {
  let response: Response;
  try {
    response = await tracer.traceFetch(
      fetch,
      new URL("/v2/me", env.VANTAGE_API_HOST),
      { headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": vantageUserAgent } },
      { env }
    );
  } catch {
    return CORE_UNAVAILABLE;
  }
  if (response.ok) return undefined;

  if (response.status === 402) {
    const body = (await response.json().catch(() => undefined)) as
      | { billing_action?: { message?: unknown; url?: unknown } }
      | undefined;
    const message = oauthDescriptionText(body?.billing_action?.message) || "This Vantage account needs an active plan.";
    const url = oauthDescriptionText(body?.billing_action?.url);
    return {
      reason: "payment_required",
      error: "access_denied",
      description: `${message}${url ? ` Fix it at ${url}.` : ""} Then connect again.`,
    };
  }

  if (response.status === 401 || response.status === 403) {
    const signup =
      env.ENVIRONMENT === "production"
        ? ` If you have no account, an agent can create one with your consent: see ${env.VANTAGE_CONSOLE_URL}/auth.md.`
        : "";
    return {
      reason: "denied",
      error: "access_denied",
      description: `Vantage did not accept this login. If you have a Vantage account at ${env.VANTAGE_CONSOLE_URL}, connect again or ask an administrator for access.${signup}`,
    };
  }

  return CORE_UNAVAILABLE;
}

/** RFC 6749 limits error_description to printable ASCII without '"' or '\'. */
function oauthDescriptionText(value: unknown): string {
  return typeof value === "string" ? value.replace(/[^\x20-\x21\x23-\x5b\x5d-\x7e]/g, "").trim() : "";
}
