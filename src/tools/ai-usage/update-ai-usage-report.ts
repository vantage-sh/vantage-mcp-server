import { pathEncode } from "@vantage-sh/vantage-client";
import z from "zod";
import { vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";
import {
  binMinutesSchema,
  chartKindSchema,
  endDateSchema,
  filterSchema,
  groupBySchema,
  reportDateIntervalSchema,
  startDateSchema,
  validateAiUsageReportDateRange,
  yAxisSchema,
} from "./schemas";

const description = `
Updates a saved AI Usage Report. Use list-ai-usage-reports to discover tokens.
`.trim();

export default registerTool({
  name: "update-ai-usage-report",
  title: "Update AI Usage Report",
  description,
  annotations: {
    destructive: false,
    openWorld: false,
    readOnly: false,
  },
  args: {
    ai_usage_report_token: vantageToken("ai_usage_report"),
    title: z.string().min(1).optional().describe("Updated title for the AI Usage Report."),
    group_by: groupBySchema,
    filter: filterSchema,
    date_interval: reportDateIntervalSchema,
    start_date: startDateSchema,
    end_date: endDateSchema,
    bin_minutes: binMinutesSchema,
    y_axis: yAxisSchema,
    chart_kind: chartKindSchema,
  },
  async execute(args, ctx) {
    validateAiUsageReportDateRange(args);

    const { ai_usage_report_token, ...body } = args;
    const response = await ctx.callVantageApi(`/v2/ai_usage_reports/${pathEncode(ai_usage_report_token)}`, body, "PUT");
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }
    return response.data;
  },
});
