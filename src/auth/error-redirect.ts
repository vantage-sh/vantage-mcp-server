import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { resolveRegisteredRedirect } from "./client-policy";

/**
 * Ends an authorization request by sending the MCP client an OAuth error. The redirect URI is
 * re-checked against the current registration, matching completeAuthorization on the success path.
 */
export async function redirectWithOAuthError(
  c: Context<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>,
  mcpAuthRequest: AuthRequest,
  error: string,
  description: string
): Promise<Response> {
  const client = await c.env.OAUTH_PROVIDER.lookupClient(mcpAuthRequest.clientId);
  const redirectUri = resolveRegisteredRedirect(mcpAuthRequest.redirectUri, client?.redirectUris ?? []);
  if (!redirectUri) {
    return c.text("Invalid redirect URI", 400);
  }

  redirectUri.searchParams.set("error", error);
  redirectUri.searchParams.set("error_description", description);
  if (mcpAuthRequest.state) {
    redirectUri.searchParams.set("state", mcpAuthRequest.state);
  }
  if (mcpAuthRequest.issuer) {
    redirectUri.searchParams.set("iss", mcpAuthRequest.issuer);
  }
  return c.redirect(redirectUri.toString());
}
