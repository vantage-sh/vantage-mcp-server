import * as oauth from "oauth4webapi";
import { OAUTH_POLICY, type UserProps } from "./types";
import { verificationGet } from "./verification";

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

export async function verifyIdentity(
  as: oauth.AuthorizationServer,
  client: oauth.Client,
  accessToken: string,
  claims: oauth.IDToken | undefined,
  refresh?: { previousClaims: Identity; rotated: boolean }
): Promise<"verified" | "denied" | "unavailable"> {
  const expected = refresh?.previousClaims ?? claims;
  if (typeof expected?.sub !== "string" || !acceptsIdentity(expected)) return "denied";
  if (claims) {
    if (!acceptsIdentity(claims) || claims.sub !== expected.sub || claims.email !== expected.email) return "denied";
    // A matching, validated ID token confirms the grant on refresh. The
    // refreshed API access token may lack permission to call UserInfo.
    if (refresh || claims.email !== undefined) return "verified";
  }

  // Check UserInfo for initial subject-only SSO and any refresh without
  // a fresh ID token. Stored claims alone never establish identity.
  const response = await verificationGet(
    () => oauth.userInfoRequest(as, client, accessToken),
    refresh?.rotated ?? false
  );
  if (!response || response.status === 429 || response.status >= 500) return "unavailable";
  try {
    const current = await oauth.processUserInfoResponse(as, client, expected.sub, response);
    return acceptsIdentity(current) && current.email === expected.email ? "verified" : "denied";
  } catch {
    return "denied";
  }
}
