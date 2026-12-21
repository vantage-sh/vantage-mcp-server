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

// Temporary staging diagnostics. Never include exception text, credentials or response bodies.
function fetchFailure(error: unknown) {
  if (!(error instanceof Error)) return "unknown";
  if (/redirect/i.test(error.message)) return "redirect";
  if (/timeout|timed out/i.test(error.message)) return "timeout";
  if (/dns|resolve/i.test(error.message)) return "dns";
  if (/tls|certificate/i.test(error.message)) return "tls";
  if (/disconnect|connection reset/i.test(error.message)) return "disconnected";
  if (error.name === "AbortError") return "aborted";
  return error instanceof TypeError ? "type_error" : "fetch_error";
}

export function fetchCoreUser(env: AppEnv, accessToken: string, rotated = false) {
  return verificationGet(async () => {
    const start = Date.now();
    try {
      const response = await tracer.traceFetch(
        fetch,
        new URL("/v2/me", env.VANTAGE_API_HOST),
        { headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": vantageUserAgent }, redirect: "error" },
        { env }
      );
      if (env.ENVIRONMENT === "staging") {
        const id = response.headers.get("x-request-id");
        const ray = response.headers.get("cf-ray");
        console.info("Staging Core verification", {
          status: response.status,
          elapsedMs: Date.now() - start,
          requestId: id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ? id : null,
          ray: ray && /^[0-9a-f]{16}-[a-z]{3}$/i.test(ray) ? ray : null,
          retryAfter: response.headers.has("retry-after"),
        });
      }
      return response;
    } catch (error) {
      if (env.ENVIRONMENT === "staging") {
        console.info("Staging Core verification", { failure: fetchFailure(error), elapsedMs: Date.now() - start });
      }
      throw error;
    }
  }, rotated);
}
