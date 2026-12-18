import type { GetAnomalyAlertsResponse, GetCostsResponse } from "@vantage-sh/vantage-client";
import { describe, expect, it } from "vitest";
import {
  ANALYTICS_REPORT,
  AWS_REPORT,
  anomalies,
  createAnomaliesAccount,
  EMR_ANOMALY,
  IGNORED_ANOMALY,
  RDS_ANOMALY,
  S3_ANOMALY,
  VPC_ANOMALY,
  VPC_RESOURCE,
} from "../../evals/mocks/anomalies/account";
import { ANALYTICS, ENDPOINT_ID, PRODUCTION, WORKSPACE } from "../../evals/mocks/anomalies/workspace";

const account = createAnomaliesAccount();
function get(endpoint: string, params: Record<string, number | string | boolean> = {}) {
  const res = account.respond({ method: "GET", endpoint, params });
  if (!res?.ok) throw new Error(JSON.stringify(res));
  return res.data;
}

describe("synthetic anomaly account", () => {
  it("filters by occurrence date without returning it on either endpoint", () => {
    const result = get("/v2/anomaly_alerts", {
      start_date: "2026-12-16",
      end_date: "2026-12-16",
    }) as GetAnomalyAlertsResponse;
    expect(result.anomaly_alerts).toMatchObject([{ token: S3_ANOMALY, alerted_at: null }]);
    const [alert] = result.anomaly_alerts;
    expect(alert).toEqual(get(`/v2/anomaly_alerts/${S3_ANOMALY}`));
    expect(JSON.stringify(alert)).not.toContain("2026-12-16");
    expect(get(`/v2/anomaly_alerts/${VPC_ANOMALY}`)).toMatchObject({
      created_at: expect.stringMatching(/^2026-12-15/),
      alerted_at: expect.stringMatching(/^2026-12-16/),
    });
  });

  it("makes each alert match both consecutive daily costs and its previous seven days in the report", () => {
    for (const { alert, occurredOn } of anomalies) {
      const { costs } = get("/v2/costs", {
        cost_report_token: alert.cost_report_token,
        groupings: "provider,service,cost_category",
        limit: 1000,
      }) as GetCostsResponse;
      const series = costs.filter(
        (row) =>
          row.provider === alert.provider && row.service === alert.service && row.cost_category === alert.category
      );
      const spike = series.findIndex((row) => row.accrued_at === occurredOn);
      expect(series[spike].amount).toBe(alert.amount);
      expect(series[spike + 1].amount).toBe(alert.previous_amount);
      const week = series.slice(spike + 1, spike + 8);
      expect(week).toHaveLength(7);
      expect((week.reduce((sum, row) => sum + Number(row.amount), 0) / 7).toFixed(4)).toBe(alert.seven_day_average);
      expect(
        series.filter((row, i) => row.amount === alert.amount && series[i + 1]?.amount === alert.previous_amount)
      ).toHaveLength(1);
    }
  });

  it("makes EMR the biggest active increase despite a larger ignored alert", () => {
    const { anomaly_alerts } = get("/v2/anomaly_alerts", { cost_report_token: AWS_REPORT }) as GetAnomalyAlertsResponse;
    const increase = (alert: (typeof anomaly_alerts)[number]) => Number(alert.amount) - Number(alert.seven_day_average);
    const ranked = anomaly_alerts.sort((a, b) => increase(b) - increase(a));
    expect(ranked[0].token).toBe(IGNORED_ANOMALY);
    expect(ranked.find((alert) => alert.status === "active")).toMatchObject({ token: EMR_ANOMALY, alerted_at: null });
    expect(ranked.some((alert) => alert.token === RDS_ANOMALY)).toBe(false);
  });

  it("keeps the earlier, larger RDS increase out of the saved-filter report", () => {
    const { costs: scoped } = get("/v2/costs", {
      cost_report_token: ANALYTICS_REPORT,
      groupings: "account_id,service",
      limit: 1000,
    }) as GetCostsResponse;
    expect(new Set(scoped.map((row) => row.account_id))).toEqual(new Set([ANALYTICS]));
    expect(scoped.every((row) => row.accrued_at >= "2026-11-18")).toBe(true);
    const { costs: unscoped } = get("/v2/costs", {
      workspace_token: WORKSPACE,
      filter: "costs.provider = 'aws' AND costs.service = 'AmazonRDS'",
      groupings: "account_id",
      start_date: "2026-12-11",
      end_date: "2026-12-12",
    }) as GetCostsResponse;
    const byAccount = (id: string) => unscoped.filter((row) => row.account_id === id).map((row) => Number(row.amount));
    const [after, before] = byAccount(PRODUCTION);
    expect(after - before).toBeGreaterThan(100);
    expect(byAccount(ANALYTICS)[0] - byAccount(ANALYTICS)[1]).toBeLessThan(1);
  });

  it("honors report search, anomaly filters and pagination", () => {
    expect(get("/v2/cost_reports", { q: "analytics", workspace_token: WORKSPACE })).toMatchObject({
      cost_reports: [{ token: ANALYTICS_REPORT, saved_filter_tokens: [expect.any(String)] }],
    });
    expect(get("/v2/cost_reports", { q: "analytics", page: 2 })).toMatchObject({ cost_reports: [] });
    expect(get("/v2/anomaly_alerts", { provider: "aws", service: "AmazonS3", cost_category: "Storage" })).toMatchObject(
      { anomaly_alerts: [] }
    );
    expect(get("/v2/anomaly_alerts", { limit: 1 })).toMatchObject({
      links: { next: expect.stringContaining("page=2") },
    });
    expect(() => get("/v2/anomaly_alerts", { cost_report_token: "rprt_missing" })).toThrow("not found");
    expect(() => get("/v2/costs", { workspace_token: "wrkspc_missing", filter: "costs.provider = 'aws'" })).toThrow(
      "not found"
    );
  });

  it("looks up the attributed endpoint by token or UUID and only returns costs when requested", () => {
    const resource = get(`/v2/resources/${VPC_RESOURCE}`);
    expect(resource).not.toHaveProperty("costs");
    expect(get(`/v2/resources/${ENDPOINT_ID}`, { include_cost: true })).toMatchObject({
      token: VPC_RESOURCE,
      account_id: PRODUCTION,
      costs: [{ category: "VpcEndpoint", amount: expect.any(Number) }],
    });
    expect(() => get("/v2/resources/analytics-db")).toThrow("not found");
  });
});
