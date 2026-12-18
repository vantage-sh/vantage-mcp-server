import { createMcpHandler, McpServer, readRequestBody } from "@modelcontextprotocol/server";
import { logInitializedClient } from "../client-attribution";
import { type CoreCredentialProps, callCoreApi, coreApiHeaders } from "../core-api";
import type { AppEnv } from "../env";
import setupRegisteredResources from "../resources";
import { serverMeta } from "../shared";
import { ACCESS_POLICY_TOOL_NAMES, hideAccessPolicyToolsFromNonOwners } from "../tools/access-policies/gating";
import { AI_USAGE_TOOL_NAMES, hideAIUsageToolsWhenDisabled } from "../tools/ai-usage/gating";
import { setupRegisteredTools, type ToolCallContext } from "../tools/structure/registerTool";
import "../tools";

export type McpApiHandler = {
  fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Response | Promise<Response>;
};

type JsonRpcMessage = { method?: unknown; params?: { name?: unknown } };

async function readJsonRpcBody(request: Request): Promise<unknown> {
  if (request.method !== "POST") return undefined;
  try {
    const body = await readRequestBody(request.clone());
    return body.tooLarge ? undefined : JSON.parse(body.text);
  } catch {
    return undefined;
  }
}

/**
 * Listings need every check. Direct calls need only the check for the requested
 * tool family. Check everything when the body can't be parsed.
 */
function needsToolCheck(body: unknown, toolNames: readonly string[]): boolean {
  if (body === undefined) return true;
  const messages = (Array.isArray(body) ? body : [body]) as JsonRpcMessage[];
  return messages.some(
    (message) =>
      message?.method === "tools/list" ||
      (message?.method === "tools/call" && toolNames.includes(message.params?.name as string))
  );
}

// This handler runs behind the authentication provider. Credentials come only
// from its validated props (or the existing development token override).
export const statelessMcpHandler: McpApiHandler = {
  async fetch(request, env, executionCtx) {
    if (new URL(request.url).pathname !== "/mcp") return new Response("Not found", { status: 404 });
    // Capture credentials per HTTP exchange. No principal, server, or transport
    // is cached in module state or stored in a Durable Object.
    const headers = coreApiHeaders(executionCtx.props as CoreCredentialProps | undefined, env);
    if (!headers) return new Response("Unauthorized", { status: 401 });

    const parsedBody = await readJsonRpcBody(request);
    const checkOwner = needsToolCheck(parsedBody, ACCESS_POLICY_TOOL_NAMES);
    const checkAIUsage = needsToolCheck(parsedBody, AI_USAGE_TOOL_NAMES);
    let initializedServer: McpServer | undefined;
    const handler = createMcpHandler(
      async () => {
        const server = new McpServer(serverMeta);
        const method = (parsedBody as JsonRpcMessage | null)?.method;
        if (method === "initialize" || method === "server/discover") initializedServer = server;
        const context: ToolCallContext = {
          env,
          waitUntil: (promise) => executionCtx.waitUntil(promise),
          callVantageApi: (endpoint, params, method) =>
            callCoreApi(env, headers, endpoint, params, method, {
              transport: "streamable-http",
              client: server.server.getClientVersion(),
              signal: request.signal,
            }),
        };
        const tools = setupRegisteredTools(server, () => context);
        setupRegisteredResources(server);
        await Promise.all([
          checkOwner && hideAccessPolicyToolsFromNonOwners(tools, context),
          checkAIUsage && hideAIUsageToolsWhenDisabled(tools, context),
        ]);
        return server;
      },
      { legacy: "stateless" }
    );
    // Keep the handler alive until the response is consumed; closing it here
    // would abort streamed results. The SDK owns per-request server teardown.
    const response = await handler.fetch(request, { parsedBody });
    if (initializedServer && response.ok) {
      logInitializedClient(initializedServer.server, "streamable-http", request.headers);
    }
    return response;
  },
};

/** Serves /mcp statelessly only when explicitly enabled. */
export function withStatelessMcp(legacy: McpApiHandler): McpApiHandler {
  return {
    fetch(request, env, ctx) {
      return (env.MCP_STATELESS_ENABLED === "true" ? statelessMcpHandler : legacy).fetch(request, env, ctx);
    },
  };
}
