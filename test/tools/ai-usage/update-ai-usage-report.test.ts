import { pathEncode } from "@vantage-sh/vantage-client";
import { expect } from "vitest";
import tool from "../../../src/tools/ai-usage/update-ai-usage-report";
import {
  dateValidatorPoisoner,
  type ExecutionTestTableItem,
  type ExtractOutputSchema,
  type ExtractValidators,
  type InferValidators,
  poisonOneValue,
  requestsInOrder,
  type SchemaTestTableItem,
  testTool,
} from "../../../src/utils/testing";
import type { AIUsageReport } from "../../../src/utils/vantage-api-types";

type Validators = ExtractValidators<typeof tool>;
type OutputSchema = ExtractOutputSchema<typeof tool>;

const minimalArguments: InferValidators<Validators> = {
  ai_usage_report_token: "ai_usg_rprt_123",
  title: undefined,
  groupings: undefined,
  filter: undefined,
  date_interval: undefined,
  start_date: undefined,
  end_date: undefined,
  bin_minutes: undefined,
  y_axis: undefined,
  chart_kind: undefined,
};

const validArguments: InferValidators<Validators> = {
  ai_usage_report_token: "ai_usg_rprt_unsafe/123",
  title: "Updated AI Report",
  groupings: ["developer"],
  filter: '{"=":["source_provider","cursor"]}',
  date_interval: "custom",
  start_date: "2026-07-01",
  end_date: "2026-07-07",
  bin_minutes: 360,
  y_axis: "usage",
  chart_kind: "bar",
};

const argumentSchemaTests: SchemaTestTableItem<Validators>[] = [
  { name: "minimal valid arguments", data: minimalArguments },
  { name: "all valid arguments", data: validArguments },
  {
    name: "rejects a token with the wrong prefix",
    data: { ...minimalArguments, ai_usage_report_token: "rprt_123" },
    expectedIssues: ["Must be a AI Usage Report token (ai_usg_rprt_*)"],
  },
  {
    name: "rejects an empty title",
    data: { ...minimalArguments, title: "" },
    expectedIssues: ["Too small: expected string to have >=1 characters"],
  },
  poisonOneValue(validArguments, "start_date", dateValidatorPoisoner),
  poisonOneValue(validArguments, "end_date", dateValidatorPoisoner),
];

const updatedReport: AIUsageReport = {
  token: "ai_usg_rprt_unsafe/123",
  title: "Updated AI Report",
  workspace_token: "wrkspc_123",
  created_by_token: "usr_123",
  created_at: "2026-07-01T12:00:00Z",
  groupings: ["developer"],
  date_interval: "custom",
  start_date: "2026-07-01",
  end_date: "2026-07-07",
  bin_minutes: 360,
  y_axis: "usage",
  chart_kind: "bar",
  filter: { "=": ["source_provider", "cursor"] },
};

const { ai_usage_report_token: _, ...expectedBody } = validArguments;

const executionTests: ExecutionTestTableItem<Validators, OutputSchema>[] = [
  {
    name: "successful call encodes the report token",
    apiCallHandler: requestsInOrder([
      {
        endpoint: `/v2/ai_usage_reports/${pathEncode("ai_usg_rprt_unsafe/123")}`,
        params: expectedBody,
        method: "PUT",
        result: { ok: true, data: updatedReport },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess(validArguments);
      expect(result).toEqual(updatedReport);
    },
  },
  {
    name: "leaves the saved start date in place on a partial update",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage_reports/ai_usg_rprt_123",
        params: { end_date: "2026-07-06" },
        method: "PUT",
        result: {
          ok: true,
          data: { ...updatedReport, token: minimalArguments.ai_usage_report_token, end_date: "2026-07-06" },
        },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess({ ...minimalArguments, end_date: "2026-07-06" });
      expect(result).toMatchObject({ start_date: "2026-07-01", end_date: "2026-07-06" });
    },
  },
  {
    name: "rejects a date with a relative interval",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...minimalArguments,
        end_date: "2026-07-06",
        date_interval: "today",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "start_date and end_date cannot be combined with a relative date_interval" }],
      });
    },
  },
  {
    name: "unsuccessful call",
    apiCallHandler: requestsInOrder([
      {
        endpoint: `/v2/ai_usage_reports/${pathEncode("ai_usg_rprt_123")}`,
        params: {
          title: undefined,
          groupings: undefined,
          filter: undefined,
          date_interval: undefined,
          start_date: undefined,
          end_date: undefined,
          bin_minutes: undefined,
          y_axis: undefined,
          chart_kind: undefined,
        },
        method: "PUT",
        result: { ok: false, errors: [{ message: "AI Usage Report not found" }] },
      },
    ]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError(minimalArguments);
      expect(error.exception).toEqual({ errors: [{ message: "AI Usage Report not found" }] });
    },
  },
];

testTool(tool, argumentSchemaTests, executionTests);
