import { nonempty, vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";
import {
  binMinutesSchema,
  chartKindSchema,
  endDateSchema,
  filterSchema,
  groupingsSchema,
  reportDateIntervalSchema,
  startDateSchema,
  validateAiUsageReportDateRange,
  yAxisSchema,
} from "./schemas";

const description = `
Creates a saved AI Usage Report for analyzing Tokenomics (AI Usage) spend, token usage, and efficiency.
`.trim();

export default registerTool({
  name: "create-ai-usage-report",
  title: "Create AI Usage Report",
  description,
  annotations: {
    destructive: false,
    openWorld: false,
    readOnly: false,
  },
  args: {
    workspace_token: vantageToken("workspace"),
    title: nonempty().describe("Title for the AI Usage Report."),
    groupings: groupingsSchema,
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

    const response = await ctx.callVantageApi("/v2/ai_usage_reports", args, "POST");
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }
    return response.data;
  },
});
