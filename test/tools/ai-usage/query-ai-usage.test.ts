import { expect } from "vitest";
import tool from "../../../src/tools/ai-usage/query-ai-usage";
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
import type { ResponseBodyForPathAndMethod } from "../../../src/utils/vantage-api-types";

type Validators = ExtractValidators<typeof tool>;
type OutputSchema = ExtractOutputSchema<typeof tool>;
type QueryResponse = ResponseBodyForPathAndMethod<"/v2/ai_usage", "GET">;

const baseArguments: InferValidators<Validators> = {
  ai_usage_report_token: undefined,
  workspace_token: undefined,
  groupings: undefined,
  date_interval: undefined,
  start_date: undefined,
  end_date: undefined,
  timezone: undefined,
  bin_minutes: undefined,
  filter: undefined,
  sort: undefined,
  direction: undefined,
  page: 1,
  limit: 25,
};

const savedReportArguments: InferValidators<Validators> = {
  ...baseArguments,
  ai_usage_report_token: "ai_usg_rprt_123",
};

const adHocArguments: InferValidators<Validators> = {
  ...baseArguments,
  workspace_token: "wrkspc_123",
  groupings: ["model", "tag:team"],
  date_interval: "last_7_days",
  timezone: "America/New_York",
  bin_minutes: 60,
  filter: '{"=":["model","claude-sonnet-4"]}',
  sort: "spend",
  direction: "desc",
  page: 1,
  limit: 50,
};

const customDateArguments: InferValidators<Validators> = {
  ...adHocArguments,
  date_interval: undefined,
  start_date: "2026-07-01",
  end_date: "2026-07-07",
};

const argumentSchemaTests: SchemaTestTableItem<Validators>[] = [
  { name: "minimal arguments", data: baseArguments },
  { name: "maximum page size", data: { ...baseArguments, limit: 100 } },
  {
    name: "rejects limits above the API maximum",
    data: { ...baseArguments, limit: 101 },
    expectedIssues: ["Too big: expected number to be <=100"],
  },
  {
    name: "accepts compound filters and multi-dimension groupings",
    data: {
      ...baseArguments,
      groupings: ["identity", "model", "tag:team"],
      filter: '{"^":[{"=":["model","m"]},{"!=":["resource_tags.team",null]}]}',
    },
  },
  {
    name: "accepts empty groupings to clear a saved report grouping",
    data: { ...baseArguments, groupings: [] },
  },
  {
    name: "accepts developer alone",
    data: { ...baseArguments, groupings: ["developer"] },
  },
  {
    name: "accepts new time-series sort fields",
    data: { ...baseArguments, sort: "timestamp" },
  },
  {
    name: "rejects developer paired with another dimension",
    data: { ...baseArguments, groupings: ["developer", "model"] },
    expectedIssues: [
      "Must contain up to 5 distinct dimensions (identity, model, session_id, source_provider, model_provider, serving_provider, or tag:<key>). Use developer or application alone.",
    ],
  },
  {
    name: "rejects duplicate grouping dimensions",
    data: { ...baseArguments, groupings: ["model", "model"] },
    expectedIssues: [
      "Must contain up to 5 distinct dimensions (identity, model, session_id, source_provider, model_provider, serving_provider, or tag:<key>). Use developer or application alone.",
    ],
  },
  {
    name: "rejects filter-only dimensions for grouping",
    data: { ...baseArguments, groupings: ["user"] },
    expectedIssues: [
      "Must contain up to 5 distinct dimensions (identity, model, session_id, source_provider, model_provider, serving_provider, or tag:<key>). Use developer or application alone.",
    ],
  },
  {
    name: "rejects a filter without an operator",
    data: { ...baseArguments, filter: '{"model":["m"]}' },
    expectedIssues: ['Use a JSON filter such as {"=":["model_provider","anthropic"]}.'],
  },
  { name: "saved report arguments", data: savedReportArguments },
  { name: "ad hoc relative date arguments", data: adHocArguments },
  { name: "ad hoc custom date arguments", data: customDateArguments },
  {
    name: "rejects wrong report token prefix",
    data: { ...baseArguments, ai_usage_report_token: "rprt_123" },
    expectedIssues: ["Must be a AI Usage Report token (ai_usg_rprt_*)"],
  },
  {
    name: "rejects custom as relative date interval",
    data: { ...adHocArguments, date_interval: "custom" as any },
    expectedIssues: ['Invalid option: expected one of "today"|"last_3_days"|"last_7_days"'],
  },
  {
    name: "rejects invalid bin_minutes",
    data: { ...adHocArguments, bin_minutes: 30 as any },
    expectedIssues: ["Invalid input"],
  },
  {
    name: "rejects invalid sort field",
    data: { ...adHocArguments, sort: "model" as any },
    expectedIssues: [
      'Invalid option: expected one of "spend"|"tokens"|"spans"|"cost_per_1m"|"cache_hit_rate"|"input_output_ratio"|"name"|"timestamp"|"input_tokens"|"output_tokens"|"cached_tokens"',
    ],
  },
  poisonOneValue(customDateArguments, "start_date", dateValidatorPoisoner),
  poisonOneValue(customDateArguments, "end_date", dateValidatorPoisoner),
];

const successData: QueryResponse = {
  links: {
    self: "https://api.vantage.sh/v2/ai_usage?page=1",
    first: "https://api.vantage.sh/v2/ai_usage?page=1",
    next: "https://api.vantage.sh/v2/ai_usage?page=2",
    last: null,
    prev: null,
  },
  ai_usage: [
    {
      timestamp: "2026-07-01T00:00:00Z",
      model: "claude-sonnet-4",
      tags: { team: "platform" },
      spans: 12,
      input_tokens: 300000,
      output_tokens: 100000,
      cached_tokens: 135000,
      tokens: 400000,
      spend: 100.0,
      cost_per_1m: 250.0,
      cache_hit_rate: 45.0,
      input_output_ratio: 3.0,
    },
  ],
};

const executionTests: ExecutionTestTableItem<Validators, OutputSchema>[] = [
  {
    name: "queries a saved report",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        params: savedReportArguments,
        method: "GET",
        result: { ok: true, data: successData },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess(savedReportArguments);
      expect(result).toEqual({
        ai_usage: successData.ai_usage,
        pagination: { hasNextPage: true, nextPage: 2 },
      });
    },
  },
  {
    name: "queries ad hoc with custom dates and no next page",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        params: customDateArguments,
        method: "GET",
        result: { ok: true, data: { ...successData, links: {} } },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess(customDateArguments);
      expect(result).toEqual({
        ai_usage: successData.ai_usage,
        pagination: { hasNextPage: false, nextPage: 0 },
      });
    },
  },
  {
    name: "serializes empty groupings as empty string to clear saved report groupings",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        params: { ...savedReportArguments, groupings: "" },
        method: "GET",
        result: { ok: true, data: { ...successData, links: {} } },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess({ ...savedReportArguments, groupings: [] });
      expect(result).toEqual({
        ai_usage: successData.ai_usage,
        pagination: { hasNextPage: false, nextPage: 0 },
      });
    },
  },
  {
    name: "requires both custom dates",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...baseArguments,
        start_date: "2026-07-01",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "start_date and end_date must both be provided together" }],
      });
    },
  },
  {
    name: "rejects relative and custom dates together",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...baseArguments,
        date_interval: "last_7_days",
        start_date: "2026-07-01",
        end_date: "2026-07-07",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "date_interval cannot be used together with start_date or end_date" }],
      });
    },
  },
  {
    name: "rejects more than seven inclusive days",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({ ...customDateArguments, end_date: "2026-07-08" });
      expect(error.exception).toEqual({
        errors: [{ message: "Custom date ranges can cover at most seven days." }],
      });
    },
  },
  {
    name: "rejects reversed custom dates",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...baseArguments,
        start_date: "2026-07-07",
        end_date: "2026-07-01",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "start_date must be on or before end_date" }],
      });
    },
  },
  {
    name: "returns Vantage API errors",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        params: savedReportArguments,
        method: "GET",
        result: { ok: false, errors: [{ message: "AI Usage Report not found" }] },
      },
    ]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError(savedReportArguments);
      expect(error.exception).toEqual({ errors: [{ message: "AI Usage Report not found" }] });
    },
  },
];

testTool(tool, argumentSchemaTests, executionTests);
