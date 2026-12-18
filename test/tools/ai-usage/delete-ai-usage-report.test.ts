import { pathEncode } from "@vantage-sh/vantage-client";
import { expect } from "vitest";
import tool from "../../../src/tools/ai-usage/delete-ai-usage-report";
import { requestsInOrder, testTool } from "../../../src/utils/testing";

testTool(
  tool,
  [
    {
      name: "accepts a report token",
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
      name: "successful call encodes and returns the report token",
      apiCallHandler: requestsInOrder([
        {
          endpoint: `/v2/ai_usage_reports/${pathEncode("ai_usg_rprt_unsafe/123")}`,
          params: {},
          method: "DELETE",
          result: { ok: true, data: undefined },
        },
      ]),
      handler: async ({ callExpectingSuccess }) => {
        const result = await callExpectingSuccess({
          ai_usage_report_token: "ai_usg_rprt_unsafe/123",
        });
        expect(result).toEqual({ token: "ai_usg_rprt_unsafe/123" });
      },
    },
    {
      name: "unsuccessful call",
      apiCallHandler: requestsInOrder([
        {
          endpoint: `/v2/ai_usage_reports/${pathEncode("ai_usg_rprt_missing")}`,
          params: {},
          method: "DELETE",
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
