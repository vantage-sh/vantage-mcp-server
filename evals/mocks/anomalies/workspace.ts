import type { ResponseBodyForPathAndMethod } from "@vantage-sh/vantage-client";
import type { CostRow } from "./costs";

type CostReport = ResponseBodyForPathAndMethod<"/v2/cost_reports", "GET">["cost_reports"][number];
// Synthetic prices keep the usage and cost series consistent for either metric.
const pricePerUnit = {
  GB: 0.01,
  Hours: 0.5,
  "vCPU-Hours": 0.05,
  "GB-Hours": 0.005,
  Requests: 0.000005,
  "GB-Month": 0.02,
};
type Series = Omit<CostRow, "accrued_at" | "amount" | "usage_amount" | "usage_unit"> & {
  usage_unit: keyof typeof pricePerUnit;
};

/** The prompts say this is today. Costs for it cover only part of the day. */
export const TODAY = "2026-12-17";
export const WORKSPACE = "wrkspc_0123456789abcdef";
export const PRODUCTION = "111111111111";
export const ANALYTICS = "222222222222";
export const ENDPOINT_ID = "vpce-0a1b2c3d4e5f60718";

export const days = Array.from({ length: 47 }, (_, index) =>
  new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10)
);

export function aws(
  service: string,
  category: string,
  subcategory: string,
  unit: Series["usage_unit"],
  account = PRODUCTION,
  region = "us-east-1"
): Series {
  return {
    provider: "aws",
    service,
    cost_category: category,
    cost_subcategory: subcategory,
    account_id: account,
    billing_account_id: account,
    charge_type: "Usage",
    usage_unit: unit,
    resource_id: service === "AmazonVPC" && account === PRODUCTION ? ENDPOINT_ID : "",
    region,
  };
}

/** One daily series at `base`, which moves to `raised` from `from` onward. */
export function series(columns: Series, base: number, raised = base, from = TODAY): CostRow[] {
  return days.map((date, index) => {
    const level = date >= from ? raised : base;
    const drift = 1 + ((index % 5) - 2) / 100;
    const amount = level * drift * (date === TODAY ? 0.15 : 1);
    return { ...columns, accrued_at: date, amount, usage_amount: amount / pricePerUnit[columns.usage_unit] };
  });
}

export const me: ResponseBodyForPathAndMethod<"/v2/me", "GET"> = {
  default_workspace_token: WORKSPACE,
  workspaces: [
    {
      token: WORKSPACE,
      name: "Acme Cloud",
      created_at: "2025-01-15T00:00:00Z",
      include_current_day_costs: true,
      enable_currency_conversion: false,
      currency: "USD",
      exchange_rate_date: "daily_rate",
    },
  ],
  bearer_token: { description: "Eval token", created_at: "2025-01-15T00:00:00Z", scope: ["read"] },
  is_account_owner: false,
};

export function costReport(
  token: string,
  title: string,
  scope: Pick<CostReport, "filter" | "saved_filter_tokens">
): CostReport {
  return {
    token,
    title,
    ...scope,
    folder_token: null,
    business_metric_tokens_with_metadata: [],
    custom_calculation_tokens: [],
    default_forecast: { kind: "baseline" },
    groupings: "service",
    settings: {
      include_credits: false,
      include_refunds: false,
      include_discounts: true,
      include_tax: true,
      amortize: true,
      unallocated: null,
      aggregate_by: "cost",
      show_previous_period: true,
    },
    created_at: "2025-01-15T00:00:00Z",
    workspace_token: WORKSPACE,
    previous_period_start_date: null,
    previous_period_end_date: null,
    start_date: "2026-11-18",
    end_date: TODAY,
    date_interval: "last_30_days",
    chart_type: "line",
    date_bin: "day",
    chart_settings: { x_axis_dimension: ["date"], y_axis_dimension: "cost" },
  };
}
