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
  "model",
] as const;

export const aiUsageSortDirections = ["asc", "desc"] as const;

export const relativeDateIntervalSchema = z
  .enum(aiUsageRelativeDateIntervals)
  .optional()
  .describe("Relative date interval. Incompatible with start_date and end_date.");

export const reportDateIntervalSchema = z
  .enum(aiUsageReportDateIntervals)
  .optional()
  .describe("Date interval for the report. For a custom range, set to custom and provide start_date and end_date.");

export const startDateSchema = dateValidator("Custom range start date, YYYY-MM-DD.").optional();

export const endDateSchema = dateValidator("Custom range end date, YYYY-MM-DD.").optional();

export const binMinutesSchema = z
  .union([z.literal(15), z.literal(60), z.literal(360), z.literal(1440)])
  .optional()
  .describe("Time bucket size in minutes (15, 60, 360, or 1440).");

export const yAxisSchema = z.enum(aiUsageYAxes).optional().describe("Metric to plot on the chart Y-axis.");

export const chartKindSchema = z.enum(aiUsageChartKinds).optional().describe("Chart visualization type.");

export const sortSchema = z.enum(aiUsageSortFields).optional().describe("Field to sort rows by.");

export const directionSchema = z.enum(aiUsageSortDirections).optional().describe("Sort direction (asc or desc).");

export const filterSchema = z.string().min(1).optional().describe("JSON-encoded filter for AI Usage data.");

export const groupBySchema = z.string().min(1).optional().describe("Dimension to group AI Usage rows by.");

export const timezoneSchema = z
  .string()
  .min(1)
  .optional()
  .describe("IANA timezone name (e.g. America/New_York or UTC).");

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

  if (args.start_date !== undefined && args.end_date !== undefined && args.start_date > args.end_date) {
    throw new MCPUserError({
      errors: [{ message: "start_date must be on or before end_date" }],
    });
  }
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

  if (args.date_interval !== "custom" && (args.start_date !== undefined || args.end_date !== undefined)) {
    throw new MCPUserError({
      errors: [{ message: "start_date and end_date require date_interval to be custom" }],
    });
  }

  if (args.date_interval === "custom" && (args.start_date === undefined || args.end_date === undefined)) {
    throw new MCPUserError({
      errors: [{ message: "custom date_interval requires start_date and end_date" }],
    });
  }

  if (args.start_date !== undefined && args.end_date !== undefined && args.start_date > args.end_date) {
    throw new MCPUserError({
      errors: [{ message: "start_date must be on or before end_date" }],
    });
  }
}
