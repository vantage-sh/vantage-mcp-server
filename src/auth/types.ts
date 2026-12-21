import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import type { JWTPayload } from "jose";

// Bind the signed consent transaction and the resulting grant to the same permissions.
// Earlier grants may only authorize reads and must go through consent again.
export const OAUTH_POLICY = "oauth-v3";

export type UserProps = {
  authKind: typeof OAUTH_POLICY;
  claims: JWTPayload;
  tokenSet: {
    accessToken: string;
    accessTokenTTL?: number;
    idToken?: string;
    refreshToken?: string;
  };
};

export type ApiTokenProps = {
  authKind: "api-token";
  tokenSet: { accessToken: string };
};

export type Auth0AuthRequest = {
  policy: typeof OAUTH_POLICY;
  mcpAuthRequest: AuthRequest;
  codeVerifier: string;
  codeChallenge: string;
  nonce: string;
  transactionState: string;
  consentToken: string;
};
