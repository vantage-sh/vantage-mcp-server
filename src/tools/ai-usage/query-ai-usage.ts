import z from "zod";
import paginationData from "../../utils/paginationData";
import { vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";
import {
  binMinutesSchema,
  directionSchema,
  endDateSchema,
  filterSchema,
  groupingsSchema,
  relativeDateIntervalSchema,
  sortSchema,
  startDateSchema,
  timezoneSchema,
  usageWorkspaceDescription,
  validateAiUsageQueryDateRange,
} from "./schemas";

const description = `
Queries paginated Tokenomics (AI Usage) time-bucketed rows, returning one row per time bucket and grouping combination with activity. Pass a saved AI Usage Report token or query ad hoc with workspace_token, groupings, date range, and filters.
`.trim();

export default registerTool({
  name: "query-ai-usage",
  title: "Query AI Usage",
  description,
  annotations: {
    destructive: false,
    openWorld: false,
    readOnly: true,
  },
  args: {
    ai_usage_report_token: vantageToken("ai_usage_report").optional(),
    workspace_token: vantageToken("workspace", {
      description: usageWorkspaceDescription,
    }).optional(),
    groupings: groupingsSchema,
    date_interval: relativeDateIntervalSchema,
    start_date: startDateSchema,
    end_date: endDateSchema,
    timezone: timezoneSchema,
    bin_minutes: binMinutesSchema.describe(
      "Bucket interval in minutes (15, 60, 360, or 1440). Defaults to the saved interval or 15."
    ),
    filter: filterSchema,
    sort: sortSchema,
    direction: directionSchema,
    page: z.number().int().min(1).optional().default(1).describe("Page number, defaults to 1"),
    limit: z.number().int().min(1).max(100).optional().describe("Number of rows per page (default 50, maximum 100)."),
  },
  async execute(args, ctx) {
    validateAiUsageQueryDateRange(args);

    const { groupings, ...rest } = args;
    const params = {
      ...rest,
      ...(groupings !== undefined
        ? { groupings: groupings.length === 0 ? ("" as unknown as string[]) : groupings }
        : {}),
    };

    const response = await ctx.callVantageApi("/v2/ai_usage", params, "GET");
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }

    return {
      ai_usage: response.data.ai_usage,
      pagination: paginationData(response.data),
    };
  },
});
