import z from "zod";
import paginationData from "../../utils/paginationData";
import { vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";
import {
  aiUsageYAxes,
  binMinutesSchema,
  directionSchema,
  endDateSchema,
  filterSchema,
  groupBySchema,
  relativeDateIntervalSchema,
  sortSchema,
  startDateSchema,
  timezoneSchema,
  usageWorkspaceDescription,
  validateAiUsageQueryDateRange,
} from "./schemas";

const MAX_CHART_RESPONSE_BYTES = 48_000;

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
      description: usageWorkspaceDescription,
    }).optional(),
    group_by: groupBySchema,
    date_interval: relativeDateIntervalSchema,
    start_date: startDateSchema,
    end_date: endDateSchema,
    timezone: timezoneSchema,
    bin_minutes: binMinutesSchema.describe(
      "Bucket size in minutes. Chart requests default to 360, including saved reports."
    ),
    chart_metric: z.enum(aiUsageYAxes).optional().describe("Include only this chart metric. Implies include_chart."),
    include_chart: z
      .boolean()
      .optional()
      .describe("Include chart series for this page. Summary metrics always cover all matching rows."),
    filter: filterSchema,
    sort: sortSchema,
    direction: directionSchema,
    page: z.number().int().min(1).optional().default(1).describe("Page number, defaults to 1"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Rows per page (default 5 with charts, otherwise 50, maximum 100)."),
  },
  async execute(args, ctx) {
    validateAiUsageQueryDateRange(args);

    const { chart_metric, ...params } = args;
    if (chart_metric && params.include_chart === false) {
      throw new MCPUserError({ errors: [{ message: "chart_metric requires include_chart to be enabled." }] });
    }
    if (chart_metric) params.include_chart = true;
    params.limit ??= params.include_chart ? 5 : 50;
    if (params.include_chart) params.bin_minutes ??= 360;

    const response = await ctx.callVantageApi("/v2/ai_usage", params, "GET");
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }

    const { chart } = response.data;
    const selected =
      chart && chart_metric
        ? {
            series: chart.series,
            points: chart.points.map((point) => ({
              date: point.date,
              minute: point.minute,
              timestamp: point.timestamp,
              [chart_metric]: point[chart_metric],
            })),
          }
        : chart;
    const result = {
      query: response.data.query,
      metrics: response.data.metrics,
      rows: response.data.rows,
      ...(selected !== undefined ? { chart: selected } : {}),
      pagination: paginationData(response.data),
    };
    if (selected && new TextEncoder().encode(JSON.stringify(result, null, 2)).byteLength > MAX_CHART_RESPONSE_BYTES) {
      throw new MCPUserError({
        errors: [
          {
            message:
              "Chart response exceeds 48 KB. Reduce limit, choose one chart_metric, increase bin_minutes, or shorten the date range.",
          },
        ],
      });
    }
    return result;
  },
});
