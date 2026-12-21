import { withLogTags } from "workers-tagged-logger";
import { isCurrentGrant } from "./auth/identity";
import { AGENT_DELEGATION_HEADER } from "./auth/request-router";
import type { ApiTokenProps, UserProps } from "./auth/types";
import { coreOAuthHeaders } from "./auth/verification";
import type { AppEnv } from "./env";
import { logger } from "./logger";
import { callApi } from "./shared";
import { datadogTraceLogTags, formatErrorsForTelemetry, tracer } from "./tracing";
import type {
  Path,
  RequestBodyForPathAndMethod,
  ResponseBodyForPathAndMethod,
  SupportedMethods,
} from "./utils/vantage-api-types";

export type CoreCredentialProps =
  | UserProps
  | ApiTokenProps
  | { authKind?: never; vantageHeaders: Record<string, string> };

/**
 * Core request headers for validated provider props. The development token
 * overrides OAuth. Returns undefined when no credential is available.
 */
export function coreApiHeaders(
  props: CoreCredentialProps | undefined,
  env: Pick<AppEnv, "ENVIRONMENT" | "VANTAGE_MCP_TOKEN" | "MCP_VERIFICATION_TOKEN">
): Record<string, string> | undefined {
  if (env.ENVIRONMENT === "development" && env.VANTAGE_MCP_TOKEN) {
    return { Authorization: `Bearer ${env.VANTAGE_MCP_TOKEN}` };
  }
  if (isCurrentGrant(props)) return coreOAuthHeaders(env, props.tokenSet.accessToken);
  if (props?.authKind === "api-token") {
    const token = props.tokenSet?.accessToken;
    return token ? { Authorization: `Bearer ${token}` } : undefined;
  }
  const delegation = props?.vantageHeaders?.[AGENT_DELEGATION_HEADER];
  return delegation?.trim() ? { [AGENT_DELEGATION_HEADER]: delegation } : undefined;
}

export function callCoreApi<
  P extends Path,
  M extends SupportedMethods<P>,
  Request extends RequestBodyForPathAndMethod<P, M>,
  Response extends ResponseBodyForPathAndMethod<P, M>,
>(
  env: AppEnv,
  headers: Record<string, string>,
  endpoint: P,
  params: Request,
  method: M,
  { transport, client, signal }: { transport: string; client?: { name: string; version: string }; signal?: AbortSignal }
): Promise<{ data: Response; ok: true } | { errors: unknown[]; ok: false }> {
  return withLogTags({}, async () => {
    logger.setTags({
      mcp_transport: transport,
      endpoint: endpoint as string,
      method: method as string,
      ...(client ? { mcp_client_name: client.name, mcp_client_version: client.version } : {}),
      ...datadogTraceLogTags(tracer.getActiveTraceContext()),
    });

    const result = await callApi<P, M, Request, Response>(
      env.VANTAGE_API_HOST,
      { ...headers },
      params,
      method,
      endpoint,
      env,
      signal
    );

    logger.setTags({ ok: result.ok, ...datadogTraceLogTags(tracer.getActiveTraceContext()) });
    if (!result.ok) {
      logger.setTags({ api_errors: formatErrorsForTelemetry(result.errors) });
      logger.error("Vantage API request failed");
    } else {
      logger.info("Vantage API request");
    }
    return result;
  });
}
