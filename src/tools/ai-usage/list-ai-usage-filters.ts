import z from "zod";
import { vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";
import {
  endDateSchema,
  filterDimensionSchema,
  relativeDateIntervalSchema,
  startDateSchema,
  timezoneSchema,
  usageWorkspaceDescription,
  validateAiUsageQueryDateRange,
} from "./schemas";

const description = `
Lists available filter values, tag keys, and tag options for Tokenomics (AI Usage) telemetry data. If truncated is true, narrow the results with dimension or q.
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
      description: usageWorkspaceDescription,
    }).optional(),
    date_interval: relativeDateIntervalSchema,
    start_date: startDateSchema,
    end_date: endDateSchema,
    timezone: timezoneSchema,
    dimension: filterDimensionSchema,
    q: z.string().trim().min(1).optional().describe("Match a substring in values or tag keys, ignoring case."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Maximum values per dimension and tag pairs overall (default 50)."),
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
