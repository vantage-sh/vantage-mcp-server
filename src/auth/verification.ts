import type { AppEnv } from "../env";
import { vantageUserAgent } from "../shared";
import { tracer } from "../tracing";

// The OAuth provider commits replacement credentials only after the callback
// succeeds. Once Auth0 has rotated, retry the failed GET with the fresh bearer
// inside this exchange. Never resubmit the consumed refresh token.
export async function verificationGet(request: () => Promise<Response>, rotated: boolean) {
  const attempt = async () => {
    try {
      return await request();
    } catch {
      return undefined;
    }
  };
  const response = await attempt();
  // Never retry a refusal, rate limit or request to back off.
  if (!rotated || (response && (response.status < 500 || response.headers.has("Retry-After")))) return response;

  await response?.body?.cancel().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 250));
  return attempt();
}

export function coreOAuthHeaders(env: Pick<AppEnv, "MCP_VERIFICATION_TOKEN">, accessToken: string) {
  return {
    Authorization: `Bearer ${accessToken}`,
    ...(env.MCP_VERIFICATION_TOKEN && { "X-Vantage-MCP-Token": env.MCP_VERIFICATION_TOKEN }),
  };
}

export function fetchCoreUser(env: AppEnv, accessToken: string, rotated = false) {
  return verificationGet(
    () =>
      tracer.traceFetch(
        fetch,
        new URL("/v2/me", env.VANTAGE_API_HOST),
        { headers: { ...coreOAuthHeaders(env, accessToken), "User-Agent": vantageUserAgent }, redirect: "error" },
        { env }
      ),
    rotated
  );
}
