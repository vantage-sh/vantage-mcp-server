import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import type { JWTPayload } from "jose";

// Only the callback writes this marker into provider-encrypted props. Never
// upgrade old authorizations at code exchange, refresh, or tool dispatch.
export const OAUTH_POLICY = "oauth-v2";

export type UserProps = {
  authKind: typeof OAUTH_POLICY;
  readOnly: boolean;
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
  readOnly: boolean;
  mcpAuthRequest: AuthRequest;
  codeVerifier: string;
  codeChallenge: string;
  nonce: string;
  transactionState: string;
  consentToken: string;
};
