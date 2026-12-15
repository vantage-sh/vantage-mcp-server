import { pathEncode } from "@vantage-sh/vantage-client";
import { vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";

const description = `
Deletes a saved AI Usage Report by token.
`.trim();

export default registerTool({
  name: "delete-ai-usage-report",
  title: "Delete AI Usage Report",
  description,
  annotations: {
    destructive: true,
    openWorld: false,
    readOnly: false,
  },
  args: {
    ai_usage_report_token: vantageToken("ai_usage_report"),
  },
  async execute(args, ctx) {
    const response = await ctx.callVantageApi(
      `/v2/ai_usage_reports/${pathEncode(args.ai_usage_report_token)}`,
      {},
      "DELETE"
    );
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }
    return { token: args.ai_usage_report_token };
  },
});
