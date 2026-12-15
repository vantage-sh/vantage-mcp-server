import { vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";
import {
  endDateSchema,
  relativeDateIntervalSchema,
  startDateSchema,
  timezoneSchema,
  validateAiUsageQueryDateRange,
} from "./schemas";

const description = `
Lists available filter values, tag keys, and tag options for Tokenomics (AI Usage) telemetry data.
`.trim();

export default registerTool({
  name: "list-ai-usage-filters",
  title: "List AI Usage Filters",
  description,
  annotations: {
    destructive: false,
    openWorld: false,
    readOnly: true,
  },
  args: {
    workspace_token: vantageToken("workspace", {
      description: "Workspace to list AI Usage filters for.",
    }).optional(),
    date_interval: relativeDateIntervalSchema,
    start_date: startDateSchema,
    end_date: endDateSchema,
    timezone: timezoneSchema,
  },
  async execute(args, ctx) {
    validateAiUsageQueryDateRange(args);

    const response = await ctx.callVantageApi("/v2/ai_usage/filters", args, "GET");
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }

    return response.data;
  },
});
