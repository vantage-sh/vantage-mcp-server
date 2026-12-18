import { describe, expect, it, vi } from "vitest";
import type { ToolHandle } from "../../../src/mcp/registration";
import { AI_USAGE_TOOL_NAMES, hideAIUsageToolsWhenDisabled } from "../../../src/tools/ai-usage/gating";
import type { ToolCallContext } from "../../../src/tools/structure/registerTool";

function toolsWithSpies() {
  const disable = vi.fn();
  const tools = new Map<string, ToolHandle>();
  for (const name of [...AI_USAGE_TOOL_NAMES, "list-budgets"]) {
    tools.set(name, { disable });
  }
  return { tools, disable };
}

function contextReturning(result: Awaited<ReturnType<ToolCallContext["callVantageApi"]>>) {
  const callVantageApi = vi.fn().mockResolvedValue(result);
  return { ctx: { callVantageApi } as unknown as ToolCallContext, callVantageApi };
}

describe("hideAIUsageToolsWhenDisabled", () => {
  it("keeps the AI Usage tools enabled when the API returns ok", async () => {
    const { tools, disable } = toolsWithSpies();
    const { ctx, callVantageApi } = contextReturning({
      ok: true,
      data: { ai_usage_reports: [] } as never,
    });

    await hideAIUsageToolsWhenDisabled(tools, ctx);

    expect(callVantageApi).toHaveBeenCalledWith("/v2/ai_usage_reports", { limit: 1 }, "GET");
    expect(disable).not.toHaveBeenCalled();
  });

  it("disables the AI Usage tools when the API returns an error or 404", async () => {
    const { tools, disable } = toolsWithSpies();
    const { ctx } = contextReturning({ ok: false, errors: [{ message: "Not Found" }] });

    await hideAIUsageToolsWhenDisabled(tools, ctx);

    expect(disable).toHaveBeenCalledTimes(AI_USAGE_TOOL_NAMES.length);
  });

  it("fails closed without rejecting when callVantageApi throws", async () => {
    const { tools, disable } = toolsWithSpies();
    const callVantageApi = vi.fn().mockRejectedValue(new Error("No authentication method available"));
    const ctx = { callVantageApi } as unknown as ToolCallContext;

    await expect(hideAIUsageToolsWhenDisabled(tools, ctx)).resolves.toBeUndefined();
    expect(disable).toHaveBeenCalledTimes(AI_USAGE_TOOL_NAMES.length);
  });

  it("leaves unrelated tools alone", async () => {
    const { tools } = toolsWithSpies();
    const disableUnrelated = vi.fn();
    tools.set("list-budgets", { disable: disableUnrelated } as unknown as ToolHandle);
    const { ctx } = contextReturning({ ok: false, errors: [{ message: "Not Found" }] });

    await hideAIUsageToolsWhenDisabled(tools, ctx);

    expect(disableUnrelated).not.toHaveBeenCalled();
  });
});
