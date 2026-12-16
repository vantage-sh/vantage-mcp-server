import { pathEncode } from "@vantage-sh/vantage-client";
import { vantageToken } from "../../utils/zod";
import MCPUserError from "../structure/MCPUserError";
import registerTool from "../structure/registerTool";

const description = `
Gets a saved AI Usage Report by token. Open in the console at https://console.vantage.sh/go/<token>.
`.trim();

export default registerTool({
  name: "get-ai-usage-report",
  title: "Get AI Usage Report",
  description,
  annotations: {
    destructive: false,
    openWorld: false,
    readOnly: true,
  },
  args: {
    ai_usage_report_token: vantageToken("ai_usage_report"),
  },
  async execute(args, ctx) {
    const response = await ctx.callVantageApi(
      `/v2/ai_usage_reports/${pathEncode(args.ai_usage_report_token)}`,
      {},
      "GET"
    );
    if (!response.ok) {
      throw new MCPUserError({ errors: response.errors });
    }
    return response.data;
  },
});
