import * as oauth from "oauth4webapi";
import { OAUTH_POLICY, type UserProps } from "./types";
import { verificationGet } from "./verification";

type Identity = { sub?: unknown; email?: unknown; email_verified?: unknown };

function acceptsIdentity(claims: Identity | undefined): boolean {
  if (typeof claims?.sub !== "string" || !claims.sub.trim()) return false;

  if (claims.email !== undefined && (typeof claims.email !== "string" || !claims.email.trim())) return false;
  if (claims.email_verified === true) return claims.email !== undefined;
  if (claims.email_verified !== undefined && claims.email_verified !== false) return false;
  if (claims.email === undefined && claims.email_verified === false) return false;

  // Core must resolve a unique linked subject when the email cannot identify the user.
  return /^(samlp|waad|adfs|google-apps)\|\S+$/.test(claims.sub);
}

function matchesIdentity(current: Identity, expected: Identity): boolean {
  return (
    acceptsIdentity(current) &&
    current.sub === expected.sub &&
    current.email === expected.email &&
    (current.email_verified === true) === (expected.email_verified === true)
  );
}

export function isCurrentGrant(
  props: (Partial<Omit<UserProps, "authKind">> & { authKind?: string }) | undefined
): props is UserProps {
  return (
    props?.authKind === OAUTH_POLICY &&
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
    if (!matchesIdentity(claims, expected)) return "denied";
    if (claims.email_verified === true || (refresh && claims.email === undefined)) return "verified";
  }

  // Confirm the bearer uses the same identity before Core resolves an unverified email by subject.
  const response = await verificationGet(
    () => oauth.userInfoRequest(as, client, accessToken),
    refresh?.rotated ?? false
  );
  if (!response || response.status === 429 || response.status >= 500) return "unavailable";
  try {
    const current = await oauth.processUserInfoResponse(as, client, expected.sub, response);
    return matchesIdentity(current, expected) ? "verified" : "denied";
  } catch {
    return "denied";
  }
}
