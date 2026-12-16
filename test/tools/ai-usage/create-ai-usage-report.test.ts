import { expect } from "vitest";
import tool from "../../../src/tools/ai-usage/create-ai-usage-report";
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

const undefineds = {
  groupings: undefined,
  filter: undefined,
  date_interval: undefined,
  start_date: undefined,
  end_date: undefined,
  bin_minutes: undefined,
  y_axis: undefined,
  chart_kind: undefined,
};

const minimalArguments: InferValidators<Validators> = {
  ...undefineds,
  workspace_token: "wrkspc_123",
  title: "AI Spend",
};

const validArguments: InferValidators<Validators> = {
  workspace_token: "wrkspc_123",
  title: "Claude Spend",
  groupings: ["model"],
  filter: '{"=":["model","claude-sonnet-4"]}',
  date_interval: "custom",
  start_date: "2026-07-01",
  end_date: "2026-07-07",
  bin_minutes: 60,
  y_axis: "spend",
  chart_kind: "line",
};

const argumentSchemaTests: SchemaTestTableItem<Validators>[] = [
  { name: "minimal valid arguments", data: minimalArguments },
  { name: "all valid arguments", data: validArguments },
  {
    name: "rejects an empty workspace token",
    data: { ...minimalArguments, workspace_token: "" },
    expectedIssues: ["Too small: expected string to have >=1 characters"],
  },
  {
    name: "rejects a workspace token with the wrong prefix",
    data: { ...minimalArguments, workspace_token: "rprt_123" },
    expectedIssues: ["Must be a Workspace token (wrkspc_*)"],
  },
  {
    name: "rejects an empty title",
    data: { ...minimalArguments, title: "" },
    expectedIssues: ["Too small: expected string to have >=1 characters"],
  },
  poisonOneValue(validArguments, "start_date", dateValidatorPoisoner),
  poisonOneValue(validArguments, "end_date", dateValidatorPoisoner),
];

const successData: AIUsageReport = {
  token: "ai_usg_rprt_123",
  title: "Claude Spend",
  workspace_token: "wrkspc_123",
  created_by_token: "usr_123",
  created_at: "2026-07-07T20:00:00Z",
  groupings: ["model"],
  date_interval: "custom",
  start_date: "2026-07-01",
  end_date: "2026-07-07",
  bin_minutes: 60,
  y_axis: "spend",
  chart_kind: "line",
  filter: { "=": ["model", "claude-sonnet-4"] },
};

const executionTests: ExecutionTestTableItem<Validators, OutputSchema>[] = [
  {
    name: "lets Core infer custom from paired dates",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage_reports",
        params: { ...validArguments, date_interval: undefined },
        method: "POST",
        result: { ok: true, data: successData },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      expect(await callExpectingSuccess({ ...validArguments, date_interval: undefined })).toEqual(successData);
    },
  },
  {
    name: "successful call",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage_reports",
        params: validArguments,
        method: "POST",
        result: { ok: true, data: successData },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess(validArguments);
      expect(result).toEqual(successData);
    },
  },
  {
    name: "rejects an incomplete custom date range",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...minimalArguments,
        start_date: "2026-07-01",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "start_date and end_date must both be provided together" }],
      });
    },
  },
  {
    name: "rejects dates with a non-custom interval",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...minimalArguments,
        start_date: "2026-07-01",
        end_date: "2026-07-07",
        date_interval: "last_7_days",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "start_date and end_date cannot be combined with a relative date_interval" }],
      });
    },
  },
  {
    name: "rejects custom interval without dates",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...minimalArguments,
        date_interval: "custom",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "custom date_interval requires start_date and end_date" }],
      });
    },
  },
  {
    name: "rejects reversed custom dates",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...minimalArguments,
        date_interval: "custom",
        start_date: "2026-07-07",
        end_date: "2026-07-01",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "start_date must be on or before end_date" }],
      });
    },
  },
  {
    name: "unsuccessful API call",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage_reports",
        params: minimalArguments,
        method: "POST",
        result: { ok: false, errors: [{ message: "Workspace not found" }] },
      },
    ]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError(minimalArguments);
      expect(error.exception).toEqual({ errors: [{ message: "Workspace not found" }] });
    },
  },
];

testTool(tool, argumentSchemaTests, executionTests);
