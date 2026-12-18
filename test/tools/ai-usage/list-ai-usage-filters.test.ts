import { expect } from "vitest";
import tool from "../../../src/tools/ai-usage/list-ai-usage-filters";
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
type FiltersResponse = ResponseBodyForPathAndMethod<"/v2/ai_usage/filters", "GET">;

const emptyArguments: InferValidators<Validators> = {
  dimension: undefined,
  q: undefined,
  limit: undefined,
  workspace_token: undefined,
  date_interval: undefined,
  start_date: undefined,
  end_date: undefined,
  timezone: undefined,
};

const validArguments: InferValidators<Validators> = {
  dimension: undefined,
  q: undefined,
  limit: undefined,
  workspace_token: "wrkspc_123",
  date_interval: "last_7_days",
  start_date: undefined,
  end_date: undefined,
  timezone: "UTC",
};

const customDateArguments: InferValidators<Validators> = {
  dimension: undefined,
  q: undefined,
  limit: undefined,
  workspace_token: "wrkspc_123",
  date_interval: undefined,
  start_date: "2026-07-01",
  end_date: "2026-07-07",
  timezone: "UTC",
};

const argumentSchemaTests: SchemaTestTableItem<Validators>[] = [
  { name: "empty arguments", data: emptyArguments },
  { name: "valid relative date arguments", data: validArguments },
  { name: "valid custom date arguments", data: customDateArguments },
  {
    name: "rejects wrong workspace token prefix",
    data: { ...emptyArguments, workspace_token: "rprt_123" },
    expectedIssues: ["Must be a Workspace token (wrkspc_*)"],
  },
  poisonOneValue(customDateArguments, "start_date", dateValidatorPoisoner),
  poisonOneValue(customDateArguments, "end_date", dateValidatorPoisoner),
];

const successData: FiltersResponse = {
  has_telemetry: true,
  truncated: false,
  filter_values: {
    model: ["claude-sonnet-4", "gpt-5"],
    source_provider: ["cursor"],
  },
  tag_keys: ["team"],
  tag_options: {
    team: ["platform", "product"],
  },
};

const executionTests: ExecutionTestTableItem<Validators, OutputSchema>[] = [
  {
    name: "forwards filter search and reports truncation",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage/filters",
        params: { ...emptyArguments, dimension: "model", q: "claude", limit: 1 },
        method: "GET",
        result: {
          ok: true,
          data: {
            has_telemetry: true,
            filter_values: { model: ["claude-4"] },
            tag_keys: [],
            tag_options: {},
            truncated: true,
          },
        },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess({ ...emptyArguments, dimension: "model", q: "claude", limit: 1 });
      expect(result).toMatchObject({ truncated: true, filter_values: { model: ["claude-4"] } });
    },
  },
  {
    name: "successful call",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage/filters",
        params: validArguments,
        method: "GET",
        result: { ok: true, data: successData },
      },
    ]),
    handler: async ({ callExpectingSuccess }) => {
      const result = await callExpectingSuccess(validArguments);
      expect(result).toEqual(successData);
    },
  },
  {
    name: "rejects incomplete custom dates",
    apiCallHandler: requestsInOrder([]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError({
        ...emptyArguments,
        start_date: "2026-07-01",
      });
      expect(error.exception).toEqual({
        errors: [{ message: "start_date and end_date must both be provided together" }],
      });
    },
  },
  {
    name: "unsuccessful call",
    apiCallHandler: requestsInOrder([
      {
        endpoint: "/v2/ai_usage/filters",
        params: emptyArguments,
        method: "GET",
        result: { ok: false, errors: [{ message: "Access denied" }] },
      },
    ]),
    handler: async ({ callExpectingMCPUserError }) => {
      const error = await callExpectingMCPUserError(emptyArguments);
      expect(error.exception).toEqual({ errors: [{ message: "Access denied" }] });
    },
  },
];

testTool(tool, argumentSchemaTests, executionTests);
