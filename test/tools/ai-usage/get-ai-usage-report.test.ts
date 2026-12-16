import { pathEncode } from "@vantage-sh/vantage-client";
import { expect } from "vitest";
import tool from "../../../src/tools/ai-usage/get-ai-usage-report";
import { requestsInOrder, testTool } from "../../../src/utils/testing";
import type { AIUsageReport } from "../../../src/utils/vantage-api-types";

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

testTool(
  tool,
  [
    {
      name: "accepts a valid report token",
      data: { ai_usage_report_token: "ai_usg_rprt_123" },
    },
    {
      name: "rejects an empty report token",
      data: { ai_usage_report_token: "" },
      expectedIssues: ["Too small: expected string to have >=1 characters"],
    },
    {
      name: "rejects a token with the wrong prefix",
      data: { ai_usage_report_token: "rprt_123" },
      expectedIssues: ["Must be a AI Usage Report token (ai_usg_rprt_*)"],
    },
  ],
  [
    {
      name: "successful call encodes the report token",
      apiCallHandler: requestsInOrder([
        {
          endpoint: `/v2/ai_usage_reports/${pathEncode("ai_usg_rprt_unsafe/123")}`,
          params: {},
          method: "GET",
          result: { ok: true, data: report },
        },
      ]),
      handler: async ({ callExpectingSuccess }) => {
        const result = await callExpectingSuccess({
          ai_usage_report_token: "ai_usg_rprt_unsafe/123",
        });
        expect(result).toEqual(report);
      },
    },
    {
      name: "unsuccessful call",
      apiCallHandler: requestsInOrder([
        {
          endpoint: `/v2/ai_usage_reports/${pathEncode("ai_usg_rprt_missing")}`,
          params: {},
          method: "GET",
          result: { ok: false, errors: [{ message: "AI Usage Report not found" }] },
        },
      ]),
      handler: async ({ callExpectingMCPUserError }) => {
        const error = await callExpectingMCPUserError({
          ai_usage_report_token: "ai_usg_rprt_missing",
        });
        expect(error.exception).toEqual({ errors: [{ message: "AI Usage Report not found" }] });
      },
    },
  ]
);
