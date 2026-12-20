import * as oauth from "oauth4webapi";
import { OAUTH_POLICY, type UserProps } from "./types";

type Identity = { sub?: unknown; email?: unknown; email_verified?: unknown };

function acceptsIdentity(claims: Identity | undefined): boolean {
  if (typeof claims?.sub !== "string" || !claims.sub.trim()) return false;

  // Some enterprise connections return only a subject. In this case Core
  // must resolve a unique existing link. Never infer SSO from the consent UI.
  if (claims.email === undefined && claims.email_verified === undefined) {
    return /^(samlp|waad|adfs|google-apps)\|\S+/.test(claims.sub);
  }
  return typeof claims.email === "string" && !!claims.email.trim() && claims.email_verified === true;
}

export function isCurrentGrant(
  props: (Partial<Omit<UserProps, "authKind">> & { authKind?: string }) | undefined
): props is UserProps {
  return (
    props?.authKind === OAUTH_POLICY &&
    typeof props.readOnly === "boolean" &&
    typeof props.tokenSet?.accessToken === "string" &&
    !!props.tokenSet.accessToken.trim() &&
    acceptsIdentity(props.claims)
  );
}

// OAuth refresh may omit the ID token. In that case check the new access
// token at UserInfo instead of trusting the previous token's claims. For
// subject-only SSO, confirm that Core will also see a subject-only identity.
export async function verifyIdentity(
  as: oauth.AuthorizationServer,
  client: oauth.Client,
  accessToken: string,
  claims: oauth.IDToken | undefined,
  expected: Identity | undefined = claims
): Promise<"verified" | "denied" | "unavailable"> {
  if (typeof expected?.sub !== "string" || !acceptsIdentity(expected)) return "denied";
  if (claims) {
    if (!acceptsIdentity(claims) || claims.sub !== expected.sub || claims.email !== expected.email) return "denied";
    if (claims.email !== undefined) return "verified";
  }

  let response: Response;
  try {
    response = await oauth.userInfoRequest(as, client, accessToken);
  } catch {
    return "unavailable";
  }
  if (response.status === 429 || response.status >= 500) return "unavailable";
  try {
    const current = await oauth.processUserInfoResponse(as, client, expected.sub, response);
    return acceptsIdentity(current) && current.email === expected.email ? "verified" : "denied";
  } catch {
    return "denied";
  }
}
