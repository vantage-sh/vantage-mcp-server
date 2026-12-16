import { expect } from "vitest";
import tool from "../../../src/tools/ai-usage/list-ai-usage-reports";
import {
  type ExecutionTestTableItem,
  type ExtractOutputSchema,
  type ExtractValidators,
  type InferValidators,
  requestsInOrder,
  type SchemaTestTableItem,
  testTool,
} from "../../../src/utils/testing";
import type { AIUsageReport } from "../../../src/utils/vantage-api-types";

type Validators = ExtractValidators<typeof tool>;
type OutputSchema = ExtractOutputSchema<typeof tool>;

const defaultArguments: InferValidators<Validators> = {
  q: undefined,
  workspace_token: undefined,
  page: 1,
  limit: 25,
};

const filteredArguments: InferValidators<Validators> = {
  q: "Engineering",
  workspace_token: "wrkspc_123",
  page: 2,
  limit: 50,
};

const argumentSchemaTests: SchemaTestTableItem<Validators>[] = [
  { name: "default arguments", data: defaultArguments },
  { name: "filtered arguments", data: filteredArguments },
  {
    name: "rejects an empty search query",
    data: { ...defaultArguments, q: "" },
    expectedIssues: ["Too small: expected string to have >=1 characters"],
  },
  {
    name: "rejects a workspace token with the wrong prefix",
    data: { ...defaultArguments, workspace_token: "rprt_123" },
    expectedIssues: ["Must be a Workspace token (wrkspc_*)"],
  },
];

const report: AIUsageReport = {
  token: "ai_usg_rprt_123",
  title: "Engineering AI Usage",
  workspace_token: "wrkspc_123",
  created_by_token: "usr_123",
  created_at: "2026-07-01T12:00:00Z",
  groupings: ["model"],
  date_interval: "last_7_days",
  start_date: null,
  end_date: null,
  bin_minutes: 60,
  y_axis: "spend",
  chart_kind: "bar",
  filter: {},
};

const executionTests: ExecutionTestTableItem<Validators, OutputSchema>[] = [
  {
    name: "successful call with pagination",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage_reports",
        params: filteredArguments,
        method: "GET",
        result: {
          ok: true,
          data: {
            ai_usage_reports: [report],
            links: { next: "https://api.vantage.sh/v2/ai_usage_reports?page=3" },
          },
        },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess(filteredArguments);
      expect(result).toEqual({
        ai_usage_reports: [report],
        pagination: { hasNextPage: true, nextPage: 3 },
      });
    },
  },
  {
    name: "unsuccessful call",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage_reports",
        params: defaultArguments,
        method: "GET",
        result: { ok: false, errors: [{ message: "Unauthorized" }] },
      },
    ]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError(defaultArguments);
      expect(error.exception).toEqual({ errors: [{ message: "Unauthorized" }] });
    },
  },
];

testTool(tool, argumentSchemaTests, executionTests);
