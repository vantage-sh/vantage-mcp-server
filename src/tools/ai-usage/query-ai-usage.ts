import z from "zod";
import paginationData from "../../utils/paginationData";
import { vantageToken } from "../../utils/zod";
import { DEFAULT_LIMIT } from "../structure/constants";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";
import {
  binMinutesSchema,
  directionSchema,
  endDateSchema,
  filterSchema,
  groupBySchema,
  relativeDateIntervalSchema,
  sortSchema,
  startDateSchema,
  timezoneSchema,
  validateAiUsageQueryDateRange,
} from "./schemas";

const description = `
Queries aggregated Tokenomics (AI Usage) metrics, grouped rows, and optional time-series chart data. Pass a saved AI Usage Report token or query ad hoc with workspace_token, group_by, date range, and filters.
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
      description: "Workspace to query AI Usage data for.",
    }).optional(),
    group_by: groupBySchema,
    date_interval: relativeDateIntervalSchema,
    start_date: startDateSchema,
    end_date: endDateSchema,
    timezone: timezoneSchema,
    bin_minutes: binMinutesSchema,
    include_chart: z.boolean().optional().describe("Include time-series chart data in the response."),
    filter: filterSchema,
    sort: sortSchema,
    direction: directionSchema,
    page: z.number().int().min(1).optional().default(1).describe("Page number, defaults to 1"),
    limit: z.number().int().min(1).max(1000).optional().default(DEFAULT_LIMIT).describe("Number of rows per page"),
  },
  async execute(args, ctx) {
    validateAiUsageQueryDateRange(args);

    const response = await ctx.callVantageApi("/v2/ai_usage", args, "GET");
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }

    return {
      query: response.data.query,
      metrics: response.data.metrics,
      rows: response.data.rows,
      ...(response.data.chart !== undefined ? { chart: response.data.chart } : {}),
      pagination: paginationData(response.data),
    };
  },
});
