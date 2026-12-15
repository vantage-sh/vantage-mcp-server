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
  group_by: undefined,
  date_interval: undefined,
  start_date: undefined,
  end_date: undefined,
  timezone: undefined,
  bin_minutes: undefined,
  include_chart: undefined,
  chart_metric: undefined,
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
  group_by: "model",
  date_interval: "last_7_days",
  timezone: "America/New_York",
  bin_minutes: 60,
  include_chart: true,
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
    name: "accepts compound filters and tag grouping",
    data: {
      ...baseArguments,
      group_by: "identity+tag:team",
      filter: '{"^":[{"=":["model","m"]},{"!=":["resource_tags.team",null]}]}',
    },
  },
  {
    name: "rejects a filter without an operator",
    data: { ...baseArguments, filter: '{"model":["m"]}' },
    expectedIssues: ['Use a JSON filter such as {"=":["model_provider","anthropic"]}.'],
  },
  {
    name: "rejects filter-only dimensions for grouping",
    data: { ...baseArguments, group_by: "user" },
    expectedIssues: ["Unsupported AI Usage grouping."],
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
    data: { ...adHocArguments, sort: "invalid" as any },
    expectedIssues: [
      'Invalid option: expected one of "spend"|"tokens"|"spans"|"cost_per_1m"|"cache_hit_rate"|"input_output_ratio"|"name"|"model"',
    ],
  },
  poisonOneValue(customDateArguments, "start_date", dateValidatorPoisoner),
  poisonOneValue(customDateArguments, "end_date", dateValidatorPoisoner),
];

const successData: QueryResponse = {
  links: {
    self: "https://api.vantage.sh/v2/ai_usage?page=1",
    next: "https://api.vantage.sh/v2/ai_usage?page=2",
    prev: null,
  },
  query: {
    group_by: "model",
    start_date: "2026-07-01",
    end_date: "2026-07-07",
    date_interval: "last_7_days",
    timezone: "America/New_York",
    bin_minutes: 60,
    filter: {},
  },
  metrics: {
    population: 10,
    total_spend: 123.45,
    total_usage: 500000,
    average_spend: 12.345,
    average_cost: 0.25,
    average_cache: 0.4,
    average_ratio: 2.5,
  },
  rows: [
    {
      name: "claude-sonnet-4",
      model: "claude-sonnet-4",
      model_providers: ["anthropic"],
      serving_providers: ["anthropic"],
      source_providers: ["cursor"],
      spend: 100.0,
      usage: 400000,
      cost: 0.25,
      cache: 0.45,
      ratio: 3.0,
    },
  ],
  chart: {
    series: ["claude-sonnet-4"],
    points: [
      {
        date: "2026-07-01",
        minute: 0,
        timestamp: "2026-07-01T00:00:00Z",
        spend: [100],
        usage: [400000],
        cache: [null],
        cost: [0.25],
        ratio: [3],
      },
    ],
  },
};

const executionTests: ExecutionTestTableItem<Validators, OutputSchema>[] = [
  {
    name: "uses smaller chart defaults and returns only the requested metric",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        params: { ...baseArguments, include_chart: true, bin_minutes: 360, limit: 5 },
        method: "GET",
        result: { ok: true, data: successData },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess({ ...baseArguments, limit: undefined, chart_metric: "usage" });
      expect(result).toMatchObject({ chart: { series: ["claude-sonnet-4"] } });
      expect(result).toHaveProperty("chart.points", [
        { date: "2026-07-01", minute: 0, timestamp: "2026-07-01T00:00:00Z", usage: [400000] },
      ]);
    },
  },
  {
    name: "rejects oversized charts with actionable retry instructions",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        params: adHocArguments,
        method: "GET",
        result: {
          ok: true,
          data: {
            ...successData,
            chart: { series: ["claude-sonnet-4"], points: Array(168).fill(successData.chart?.points[0]) },
          },
        },
      },
    ]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError(adHocArguments);
      expect(error.exception).toMatchObject({ errors: [{ message: expect.stringContaining("Reduce limit") }] });
    },
  },
  {
    name: "uses Core defaults when pagination is omitted",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        method: "GET",
        params: { ...baseArguments, page: 1, limit: 50 },
        result: { ok: true, data: successData },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      await callExpectingSuccess({ ...baseArguments, page: undefined, limit: undefined });
    },
  },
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
        query: successData.query,
        metrics: successData.metrics,
        rows: successData.rows,
        chart: successData.chart,
        pagination: { hasNextPage: true, nextPage: 2 },
      });
    },
  },
  {
    name: "queries ad hoc without chart",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage",
        params: customDateArguments,
        method: "GET",
        result: { ok: true, data: { ...successData, chart: undefined, links: {} } },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess(customDateArguments);
      expect(result).toEqual({
        query: successData.query,
        metrics: successData.metrics,
        rows: successData.rows,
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
