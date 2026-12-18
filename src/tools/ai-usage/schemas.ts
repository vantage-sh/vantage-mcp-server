import z from "zod";
import dateValidator from "../../utils/dateValidator";
import MCPUserError from "../structure/MCPUserError";

export const aiUsageRelativeDateIntervals = ["today", "last_3_days", "last_7_days"] as const;

export const aiUsageReportDateIntervals = [...aiUsageRelativeDateIntervals, "custom"] as const;

export const aiUsageBinMinutes = [15, 60, 360, 1440] as const;

export const aiUsageYAxes = ["spend", "usage", "cost", "cache", "ratio"] as const;

export const aiUsageChartKinds = ["bar", "line"] as const;

export const aiUsageSortFields = [
  "spend",
  "tokens",
  "spans",
  "cost_per_1m",
  "cache_hit_rate",
  "input_output_ratio",
  "name",
  "timestamp",
  "input_tokens",
  "output_tokens",
  "cached_tokens",
] as const;

export const aiUsageSortDirections = ["asc", "desc"] as const;

export const relativeDateIntervalSchema = z
  .enum(aiUsageRelativeDateIntervals)
  .optional()
  .describe("Relative date interval. Incompatible with start_date and end_date.");

export const reportDateIntervalSchema = z
  .enum(aiUsageReportDateIntervals)
  .optional()
  .describe(
    "Dates imply custom. Provide both dates on creation. Updating an existing custom range can change either date independently."
  );

export const startDateSchema = dateValidator(
  "Custom range start date, YYYY-MM-DD. Use at most seven consecutive days."
).optional();

export const endDateSchema = dateValidator("Inclusive end date, YYYY-MM-DD, no later than today.").optional();

export const binMinutesSchema = z
  .union([z.literal(15), z.literal(60), z.literal(360), z.literal(1440)])
  .optional()
  .describe("Time bucket size in minutes (15, 60, 360, or 1440).");

export const yAxisSchema = z.enum(aiUsageYAxes).optional().describe("Metric to plot on the chart Y-axis.");

export const chartKindSchema = z.enum(aiUsageChartKinds).optional().describe("Chart visualization type.");

export const sortSchema = z.enum(aiUsageSortFields).optional().describe("Field to sort rows by.");

export const directionSchema = z.enum(aiUsageSortDirections).optional().describe("Sort direction (asc or desc).");

const secondaryDimensions = ["model", "session_id", "source_provider", "model_provider", "serving_provider"] as const;
const filterColumns = ["identity", "user", "application", ...secondaryDimensions] as const;
export const filterDimensionSchema = z
  .enum([...filterColumns, "tag"])
  .optional()
  .describe("Return one dimension, or tag for resource tags. Omit to search all dimensions.");

export const usageWorkspaceDescription =
  "Apply this workspace's source settings to account-wide usage. Demo workspaces only show their own sample data.";

function isFilterRule(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 40) return false;
  const entries = Object.entries(value);
  if (entries.length === 0) return depth === 0;
  if (entries.length !== 1) return false;
  const [operator, operands] = entries[0];
  if (!Array.isArray(operands) || operands.length === 0) return false;
  if (operator === "^" || operator === "||") return operands.every((rule) => isFilterRule(rule, depth + 1));

  const [column, target] = operands;
  if (operands.length !== 2 || typeof column !== "string" || column.includes("\0")) return false;
  const tag = column.startsWith("resource_tags.") && column.slice("resource_tags.".length).trim().length > 0;
  if (operator === "!=") return tag && target === null;
  return (
    operator === "=" &&
    (tag || (filterColumns as readonly string[]).includes(column)) &&
    typeof target === "string" &&
    target.trim().length > 0 &&
    !target.includes("\0")
  );
}

export const filterSchema = z
  .string()
  .refine((value) => {
    try {
      return isFilterRule(JSON.parse(value));
    } catch {
      return false;
    }
  }, 'Use a JSON filter such as {"=":["model_provider","anthropic"]}.')
  .optional()
  .describe(
    'JSON string. Discover columns and values with list-ai-usage-filters. Use {"=":["model_provider","anthropic"]} or {"=":["resource_tags.team","platform"]}. Match missing tags with {"!=":["resource_tags.team",null]}. Combine rules with {"^":[...]} (AND) or {"||":[...]} (OR). Use {} to clear filters.'
  );

const directGroupingDimensions = ["identity", ...secondaryDimensions];
const identityOnlyDimensions = ["developer", "application"];

function isValidGroupings(groupings: string[]): boolean {
  if (groupings.length > 5) return false;
  if (new Set(groupings).size !== groupings.length) return false;
  if (groupings.length === 1 && identityOnlyDimensions.includes(groupings[0])) return true;
  return groupings.every(
    (value) =>
      directGroupingDimensions.includes(value) ||
      (value.startsWith("tag:") && value.slice(4).trim().length > 0 && !value.includes("\0"))
  );
}

export const groupingsSchema = z
  .array(z.string())
  .max(5)
  .refine(
    isValidGroupings,
    "Must contain up to 5 distinct dimensions (identity, model, session_id, source_provider, model_provider, serving_provider, or tag:<key>). Use developer or application alone."
  )
  .optional()
  .describe(
    "Up to 5 distinct grouping dimensions in order: identity, model, session_id, source_provider, model_provider, serving_provider, or tag:<key>. Use developer or application alone. Pass [] to clear a saved grouping."
  );

export const timezoneSchema = z
  .string()
  .min(1)
  .optional()
  .describe("IANA timezone name (e.g. America/New_York or UTC).");

function validateCustomRange(start?: string, end?: string) {
  if (!start || !end) return;
  if (start > end) {
    throw new MCPUserError({ errors: [{ message: "start_date must be on or before end_date" }] });
  }
  if (Date.parse(end) - Date.parse(start) >= 7 * 86_400_000) {
    throw new MCPUserError({ errors: [{ message: "Custom date ranges can cover at most seven days." }] });
  }
}

type AiUsageQueryDateRange = {
  start_date?: string;
  end_date?: string;
  date_interval?: (typeof aiUsageRelativeDateIntervals)[number];
};

export function validateAiUsageQueryDateRange(args: AiUsageQueryDateRange) {
  if (!!args.start_date !== !!args.end_date) {
    throw new MCPUserError({
      errors: [{ message: "start_date and end_date must both be provided together" }],
    });
  }

  if (args.date_interval !== undefined && args.start_date !== undefined) {
    throw new MCPUserError({
      errors: [{ message: "date_interval cannot be used together with start_date or end_date" }],
    });
  }

  validateCustomRange(args.start_date, args.end_date);
}

type AiUsageReportDateRange = {
  start_date?: string;
  end_date?: string;
  date_interval?: (typeof aiUsageReportDateIntervals)[number];
};

export function validateAiUsageReportDateRange(args: AiUsageReportDateRange) {
  if (!!args.start_date !== !!args.end_date) {
    throw new MCPUserError({
      errors: [{ message: "start_date and end_date must both be provided together" }],
    });
  }

  if (args.date_interval === "custom" && (args.start_date === undefined || args.end_date === undefined)) {
    throw new MCPUserError({
      errors: [{ message: "custom date_interval requires start_date and end_date" }],
    });
  }

  validateAiUsageReportUpdate(args);
}

export function validateAiUsageReportUpdate(args: AiUsageReportDateRange) {
  if (args.date_interval && args.date_interval !== "custom" && (args.start_date || args.end_date)) {
    throw new MCPUserError({
      errors: [{ message: "start_date and end_date cannot be combined with a relative date_interval" }],
    });
  }
  validateCustomRange(args.start_date, args.end_date);
}
