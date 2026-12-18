import { logger } from "./logger";
import { datadogTraceLogTags, tracer } from "./tracing";

export function logInitializedClient(
  server: { getClientVersion(): { name: string; version: string } | undefined },
  transportType: string,
  headers?: HeadersInit
): void {
  try {
    const client = server.getClientVersion();
    if (!client) return;
    logger
      .withTags({
        mcp_transport: transportType,
        mcp_client_name: client.name,
        mcp_client_version: client.version,
        ...datadogTraceLogTags(tracer.extractTraceContext(headers ? new Headers(headers) : undefined)),
      })
      .info("MCP client initialized");
  } catch {
    // Attribution is best effort and must never break initialization.
  }
}
