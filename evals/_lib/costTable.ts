import type { MockResponse } from "./mockAccount";

const COLUMNS = ["provider", "service", "cost_category", "cost_subcategory", "account_id", "region"] as const;
type Column = (typeof COLUMNS)[number];

export type CostRow = Record<Column, string> & { accrued_at: string; amount: number };
export type RowFilter = (row: CostRow) => boolean;

const VQL_COLUMNS: Record<string, Column> = {
  provider: "provider",
  service: "service",
  category: "cost_category",
  subcategory: "cost_subcategory",
  account_id: "account_id",
  region: "region",
};

const TOKEN = /\s*(?:(\(|\)|,|!=|=)|'([^']*)'|([A-Za-z_][\w.]*))/y;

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
    const column = VQL_COLUMNS[tokens[next]?.text.match(/^costs\.(\w+)$/)?.[1] ?? ""];
    if (!column) throw new Error(`Unsupported VQL: ${tokens[next]?.text ?? "empty filter"}`);
    next += 1;
    if (take("=")) {
      const value = literal();
      return (row) => row[column] === value;
    }
    if (take("!=")) {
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
  const groupings = String(params.groupings ?? "provider,service,account_id").split(",");
  const unknown = groupings.filter((grouping) => !(COLUMNS as readonly string[]).includes(grouping));
  if (unknown.length > 0) throw new Error(`Unsupported grouping: ${unknown.join(", ")}`);
  const columns = groupings as Column[];
  const filter = typeof params.filter === "string" ? parseCostFilter(params.filter) : () => true;
  const start = String(params.start_date ?? "");
  const end = String(params.end_date ?? "9999-12-31");

  const groups = new Map<string, { date: string; key: string; values: Partial<CostRow>; amount: number }>();
  const totals = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    if (row.accrued_at < start || row.accrued_at > end || !scope(row) || !filter(row)) continue;
    const date = binStart(row.accrued_at, params.date_bin);
    const key = JSON.stringify(columns.map((column) => row[column]));
    const id = `${date} ${key}`;
    const group = groups.get(id) ?? {
      date,
      key,
      values: Object.fromEntries(columns.map((column) => [column, row[column]])),
      amount: 0,
    };
    group.amount += row.amount;
    groups.set(id, group);
    totals.set(key, (totals.get(key) ?? 0) + row.amount);
    total += row.amount;
  }

  const direction = params.sort_direction === "desc" ? -1 : 1;
  const sortColumn = params.sort_column as string | undefined;
  const sorted = [...groups.values()].sort((a, b) => {
    const byDate = b.date.localeCompare(a.date);
    if (sortColumn === "amount") {
      const byTotal = (totals.get(a.key) ?? 0) - (totals.get(b.key) ?? 0);
      return direction * byTotal || a.key.localeCompare(b.key) || byDate;
    }
    const byColumn = sortColumn
      ? String(a.values[sortColumn as Column]).localeCompare(String(b.values[sortColumn as Column]))
      : 0;
    return direction * byColumn || byDate || a.key.localeCompare(b.key);
  });

  const page = Number(params.page ?? 1);
  const limit = Number(params.limit ?? 100);
  return {
    ok: true,
    data: {
      links:
        page * limit < sorted.length ? { next: `https://api.vantage.sh/v2/costs?page=${page + 1}` } : { next: null },
      total_cost: { amount: total.toFixed(2), currency: "USD" },
      costs: sorted.slice((page - 1) * limit, page * limit).map(({ date, values, amount }) => ({
        accrued_at: date,
        amount: amount.toFixed(4),
        currency: "USD",
        ...values,
      })),
    },
  };
}
