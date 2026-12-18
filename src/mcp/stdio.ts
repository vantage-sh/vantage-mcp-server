import { McpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import setupRegisteredResources from "../resources";
import { callApi, serverMeta } from "../shared";
import { hideAccessPolicyToolsFromNonOwners } from "../tools/access-policies/gating";
import { hideAIUsageToolsWhenDisabled } from "../tools/ai-usage/gating";
import { setupRegisteredTools, type ToolCallContext } from "../tools/structure/registerTool";

// Side effect import to register all tools
import "../tools";

export function startStdio(getSkillCatalog: () => Promise<SkillCatalog>) {
  if (!process.env.VANTAGE_TOKEN) {
    console.error("VANTAGE_TOKEN environment variable is required.");
    process.exit(1);
  }

  const ctx: ToolCallContext = {
    callVantageApi: async (endpoint, params, method) => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${process.env.VANTAGE_TOKEN}`,
      };

      return callApi(process.env.VANTAGE_API_HOST || "https://api.vantage.sh", headers, params, method, endpoint);
    },
  };

  serveStdio(async () => {
    const server = new McpServer(serverMeta, { extensions: [await getSkillCatalog()] });
    const tools = setupRegisteredTools(server, () => ctx);
    setupRegisteredResources(server);
    await Promise.all([hideAccessPolicyToolsFromNonOwners(tools, ctx), hideAIUsageToolsWhenDisabled(tools, ctx)]);
    return server;
  });
}
