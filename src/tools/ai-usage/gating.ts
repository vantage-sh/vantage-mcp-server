import type { ToolHandle } from "../../mcp/registration";
import type { ToolCallContext } from "../structure/registerTool";

export const AI_USAGE_TOOL_NAMES = [
  "query-ai-usage",
  "list-ai-usage-filters",
  "list-ai-usage-reports",
  "get-ai-usage-report",
  "create-ai-usage-report",
  "update-ai-usage-report",
  "delete-ai-usage-report",
];

/**
 * Tokenomics (AI Usage) tools are gated behind the `scout_tokenomics_api`
 * feature flag in Core, which returns 404 on `/v2/ai_usage_reports` when
 * disabled. Anything short of an OK probe hides the tools, so errors fail
 * closed.
 *
 * Call before connecting the transport so the tools never appear in the first
 * `tools/list` response when disabled.
 */
export async function hideAIUsageToolsWhenDisabled(
  tools: Map<string, ToolHandle>,
  ctx: ToolCallContext
): Promise<void> {
  if (await isAIUsageEnabled(ctx)) {
    return;
  }

  for (const name of AI_USAGE_TOOL_NAMES) {
    tools.get(name)?.disable();
  }
}

async function isAIUsageEnabled(ctx: ToolCallContext): Promise<boolean> {
  try {
    const response = await ctx.callVantageApi("/v2/ai_usage_reports", { limit: 1 }, "GET");
    return response.ok;
  } catch {
    // Runs during server startup, where callVantageApi throws on missing
    // credentials or network failure. Swallow it so the session still starts.
    return false;
  }
}
