import { describe, expect, it } from "vitest";
import { type CostRow, parseCostFilter, queryCosts } from "../../evals/mocks/anomalies/costs";

function row(overrides: Partial<CostRow>): CostRow {
  return {
    accrued_at: "2026-12-01",
    amount: 10,
    usage_unit: "GB",
    usage_amount: 1000,
    provider: "aws",
    service: "AmazonVPC",
    cost_category: "VpcEndpoint",
    cost_subcategory: "Bytes",
    account_id: "111111111111",
    billing_account_id: "111111111111",
    charge_type: "Usage",
    resource_id: "vpce-123",
    region: "us-east-1",
    ...overrides,
  };
}

const rows = [
  row({}),
  row({ cost_subcategory: "Hours", amount: 5, usage_unit: "Hours", usage_amount: 11000 }),
  row({ accrued_at: "2026-12-02", amount: 30, usage_amount: 3000 }),
  row({ service: "AmazonS3", cost_category: "Storage", amount: 12 }),
];

describe("parseCostFilter", () => {
  it.each([
    ["(costs.provider = 'aws') AND (costs.service = 'AmazonS3' AND costs.category = 'Storage')", 1],
    [
      "((costs.provider = 'aws') OR (costs.provider = 'databricks')) AND costs.service IN ('AmazonVPC', 'AmazonEC2')",
      3,
    ],
    ["costs.provider = 'gcp' OR costs.service = 'AmazonS3' AND costs.provider = 'aws'", 1],
    ["costs.service = 'AmazonVPC' and costs.subcategory NOT IN ('Hours')", 2],
  ])("evaluates %s", (vql, count) => {
    expect(rows.filter(parseCostFilter(vql))).toHaveLength(count);
  });

  it.each([
    "tags.name = 'environment'",
    "costs.service LIKE '%VPC%'",
    "(costs.provider = 'aws'",
    "costs.provider = 'aws' costs.service = 'x'",
    "",
  ])("rejects VQL it does not model: %s", (vql) => {
    expect(() => parseCostFilter(vql)).toThrow(/Unsupported VQL/);
  });
});

describe("queryCosts", () => {
  it("groups by day, newest first, and returns only the requested columns", () => {
    expect(
      queryCosts(rows, { filter: "costs.service = 'AmazonVPC'", groupings: "service", date_bin: "day" })
    ).toMatchObject({
      ok: true,
      data: {
        total_cost: { amount: "45.00" },
        costs: [
          { accrued_at: "2026-12-02", amount: "30.0000", currency: "USD", service: "AmazonVPC" },
          { accrued_at: "2026-12-01", amount: "15.0000", currency: "USD", service: "AmazonVPC" },
        ],
      },
    });
  });

  it("ranks whole groupings by amount and links to the next page", () => {
    const params = { groupings: "service", sort_column: "amount", sort_direction: "desc", limit: 2 };
    expect(queryCosts(rows, params)).toMatchObject({
      data: {
        links: { next: expect.stringContaining("page=2") },
        costs: [{ service: "AmazonVPC" }, { service: "AmazonVPC" }],
      },
    });
    expect(queryCosts(rows, { ...params, page: 2 })).toMatchObject({
      data: { links: { next: null }, costs: [{ service: "AmazonS3" }] },
    });
  });

  it("applies the report scope, the date range and monthly bins", () => {
    expect(
      queryCosts(
        rows,
        { groupings: "provider", date_bin: "month", start_date: "2026-12-01", end_date: "2026-12-01" },
        (candidate) => candidate.service === "AmazonVPC"
      )
    ).toMatchObject({ data: { costs: [{ accrued_at: "2026-12-01", amount: "15.0000", provider: "aws" }] } });
  });

  it("keeps usage units separate, ranks by quantity and still reports cost", () => {
    const params = {
      filter: "costs.provider = 'aws' AND costs.service = 'AmazonVPC'",
      groupings: "service",
      "settings[aggregate_by]": "usage",
      sort_column: "usage_amount",
      sort_direction: "desc",
    };
    expect(queryCosts(rows, params)).toMatchObject({
      data: {
        total_cost: { amount: "45.00" },
        total_usage: [
          { unit: "GB", amount: "4000.00" },
          { unit: "Hours", amount: "11000.00" },
        ],
        costs: [
          { usage_unit: "Hours", amount: "5.0000", usage: { unit: "Hours", amount: "11000.0000" } },
          { usage_unit: "GB", amount: "30.0000", usage: { unit: "GB", amount: "3000.0000" } },
          { usage_unit: "GB", amount: "10.0000", usage: { unit: "GB", amount: "1000.0000" } },
        ],
      },
    });
    expect(queryCosts(rows, { ...params, "settings[aggregate_by]": "cost" })).toMatchObject({ ok: false });
  });

  it("models a full last page and refuses unknown metrics or invalid sorts", () => {
    const params = { groupings: "service", limit: 3 };
    expect(queryCosts(rows, params)).toMatchObject({ data: { links: { next: expect.stringContaining("page=2") } } });
    expect(queryCosts(rows, { ...params, page: 2 })).toMatchObject({ data: { costs: [], links: { next: null } } });
    expect(queryCosts(rows, { ...params, sort_column: "region" })).toMatchObject({ ok: false });
    expect(() => queryCosts(rows, { "settings[aggregate_by]": "count" })).toThrow("Unsupported metric");
  });

  it("rejects groupings it does not model", () => {
    expect(() => queryCosts(rows, { groupings: "tag:team" })).toThrow("Unsupported grouping: tag:team");
  });
});
