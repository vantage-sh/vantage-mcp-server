import type { GetCostsResponse } from "@vantage-sh/vantage-client";
import type { MockResponse } from "../../_lib/mockAccount";

const COLUMNS = [
  "provider",
  "service",
  "cost_category",
  "cost_subcategory",
  "account_id",
  "region",
  "billing_account_id",
  "resource_id",
  "charge_type",
  "usage_unit",
] as const;
type Column = (typeof COLUMNS)[number];

type Cost = GetCostsResponse["costs"][number];
// Core serializes one total per unit as an array. The client's legacy patch types it as a map.
type CostsResponse = Omit<GetCostsResponse, "total_usage"> & { total_usage?: { unit: string; amount: string }[] };
export type CostRow = { [K in Column]: NonNullable<Cost[K]> } & {
  accrued_at: string;
  amount: number;
  usage_amount: number;
};
export type RowFilter = (row: CostRow) => boolean;

const VQL_COLUMNS = new Map<string, Column>([
  ["costs.provider", "provider"],
  ["costs.service", "service"],
  ["costs.category", "cost_category"],
  ["costs.subcategory", "cost_subcategory"],
  ["costs.sub_category", "cost_subcategory"],
  ["costs.resource_id", "resource_id"],
  ["costs.provider_account_id", "billing_account_id"],
  ["costs.charge_type", "charge_type"],
  ["costs.usage_unit", "usage_unit"],
  ["costs.account_id", "account_id"],
  ["costs.region", "region"],
]);

const TOKEN = /\s*(?:(\(|\)|,|!=|<>|=)|'([^']*)'|([A-Za-z_][\w.]*))/y;

/** Parses the VQL that cost questions need: AND, OR, parentheses, =, !=, IN and NOT IN. Throws on anything else. */
export function parseCostFilter(vql: string): RowFilter {
  const tokens: { text: string; literal: boolean }[] = [];
  const source = vql.trim();
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`Unsupported VQL at: ${source.slice(at)}`);
    tokens.push({ text: match[1] ?? match[2] ?? match[3], literal: match[2] !== undefined });
  }

  let next = 0;
  const isKeyword = (word: string) => !tokens[next]?.literal && tokens[next]?.text.toUpperCase() === word;
  const take = (word: string) => {
    if (!isKeyword(word)) return false;
    next += 1;
    return true;
  };
  const expect = (word: string) => {
    if (!take(word)) throw new Error(`Unsupported VQL: expected ${word} in ${vql}`);
  };
  const literal = () => {
    const token = tokens[next];
    if (!token?.literal) throw new Error(`Unsupported VQL: expected a quoted value in ${vql}`);
    next += 1;
    return token.text;
  };

  function either(): RowFilter {
    const options = [both()];
    while (take("OR")) options.push(both());
    return (row) => options.some((option) => option(row));
  }
  function both(): RowFilter {
    const conditions = [condition()];
    while (take("AND")) conditions.push(condition());
    return (row) => conditions.every((matches) => matches(row));
  }
  function condition(): RowFilter {
    if (take("(")) {
      const inner = either();
      expect(")");
      return inner;
    }
    const token = tokens[next];
    const column = VQL_COLUMNS.get(token?.text);
    if (token?.literal || !column) throw new Error(`Unsupported VQL: ${token?.text ?? "empty filter"}`);
    next += 1;
    if (take("=")) {
      const value = literal();
      if (value === "*" && column === "provider") return () => true;
      return (row) => row[column] === value;
    }
    if (take("!=") || take("<>")) {
      const value = literal();
      return (row) => row[column] !== value;
    }
    const negated = take("NOT");
    expect("IN");
    expect("(");
    const values = [literal()];
    while (take(",")) values.push(literal());
    expect(")");
    return (row) => values.includes(row[column]) !== negated;
  }

  const filter = either();
  if (next !== tokens.length) throw new Error(`Unsupported VQL: ${tokens[next].text}`);
  return filter;
}

function binStart(date: string, bin: unknown): string {
  if (bin === "month") return `${date.slice(0, 7)}-01`;
  if (bin !== "week") return date;
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** Answers GET /v2/costs the way the API does: filter, group, bin by date, sort and page. */
export function queryCosts(
  rows: readonly CostRow[],
  params: Record<string, unknown>,
  scope: RowFilter = () => true
): MockResponse {
  // The fixture only has ordinary usage charges. Credits, discounts, amortization, tax and
  // refund switches therefore have no effect. Never answer a different metric with cost data.
  const metric = params["settings[aggregate_by]"] ?? "cost";
  if (metric !== "cost" && metric !== "usage") throw new Error(`Unsupported metric: ${metric}`);
  const groupings = String(params.groupings || "provider,service,account_id").split(",");
  // Core always separates incompatible units for usage queries.
  if (metric === "usage" && !groupings.includes("usage_unit")) groupings.push("usage_unit");
  const unknown = groupings.filter((grouping) => !(COLUMNS as readonly string[]).includes(grouping));
  if (unknown.length > 0) throw new Error(`Unsupported grouping: ${unknown.join(", ")}`);
  const columns = groupings as Column[];
  const filter = typeof params.filter === "string" ? parseCostFilter(params.filter) : () => true;
  const start = String(params.start_date ?? "").slice(0, 10);
  const end = String(params.end_date ?? "9999-12-31").slice(0, 10);
  if (start > end) return { ok: false, errors: ["start_date must be on or before end_date."] };

  const groups = new Map<
    string,
    { date: string; key: string; values: Partial<Pick<CostRow, Column>>; amount: number; usage: number }
  >();
  const sortColumn = params.sort_column as string | undefined;
  const byMetric = sortColumn === "amount" || sortColumn === "usage_amount";
  if (sortColumn === "usage_amount" && metric !== "usage") {
    return { ok: false, errors: ["sort_column=usage_amount requires settings[aggregate_by]=usage."] };
  }
  if (sortColumn && !byMetric && !groupings.includes(sortColumn)) {
    return { ok: false, errors: ["sort_column must be a selected grouping."] };
  }
  const totals = new Map<string, number>();
  const usageByUnit = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    if (row.accrued_at < start || row.accrued_at > end || !scope(row) || !filter(row)) continue;
    const date = binStart(row.accrued_at, params.date_bin);
    const key = JSON.stringify(columns.map((column) => row[column]));
    const id = `${date} ${key}`;
    const group = groups.get(id) ?? {
      date,
      key,
      values: Object.fromEntries(columns.filter((column) => row[column]).map((column) => [column, row[column]])),
      amount: 0,
      usage: 0,
    };
    group.amount += row.amount;
    group.usage += row.usage_amount;
    groups.set(id, group);
    totals.set(key, (totals.get(key) ?? 0) + (sortColumn === "usage_amount" ? row.usage_amount : row.amount));
    usageByUnit.set(row.usage_unit, (usageByUnit.get(row.usage_unit) ?? 0) + row.usage_amount);
    total += row.amount;
  }

  const direction = params.sort_direction === "desc" ? -1 : 1;
  const sorted = [...groups.values()].sort((a, b) => {
    const byDate = b.date.localeCompare(a.date);
    if (byMetric) {
      const byTotal = (totals.get(a.key) ?? 0) - (totals.get(b.key) ?? 0);
      return direction * byTotal || a.key.localeCompare(b.key) || byDate;
    }
    const byColumn = sortColumn
      ? String(a.values[sortColumn as Column]).localeCompare(String(b.values[sortColumn as Column]))
      : 0;
    return direction * byColumn || byDate || (sortColumn ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key));
  });

  const page = Math.max(1, Number(params.page ?? 1));
  const limit = Number(params.limit ?? 100);
  const pageRows = sorted.slice((page - 1) * limit, page * limit);
  return {
    ok: true,
    data: {
      // Core advertises a next page whenever the current page is full.
      links: { next: pageRows.length === limit ? `https://api.vantage.sh/v2/costs?page=${page + 1}` : null },
      total_cost: { amount: total.toFixed(2), currency: "USD" },
      ...(metric === "usage"
        ? {
            total_usage: [...usageByUnit].map(([unit, amount]) => ({ unit, amount: amount.toFixed(2) })),
          }
        : {}),
      costs: pageRows.map(({ date, values, amount, usage }) => ({
        accrued_at: date,
        amount: amount.toFixed(4),
        currency: "USD",
        ...(metric === "usage" ? { usage: { amount: usage.toFixed(4), unit: values.usage_unit } } : {}),
        ...values,
      })),
    } satisfies CostsResponse,
  };
}
