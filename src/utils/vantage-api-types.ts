import type {
  UpdateCostReportRequest as ClientCostReportUpdate,
  SupportedMethods as ClientMethods,
  Path as ClientPath,
  RequestBodyForPathAndMethod as ClientRequest,
  ResponseBodyForPathAndMethod as ClientResponse,
  pathEncode,
} from "@vantage-sh/vantage-client";

// The published client omits these feature-gated endpoints. Keep this contract
// aligned with Core's v2 CustomCalculations endpoint until the client includes it.
export type CustomCalculationDefinition = {
  title: string;
  description?: string | null;
  operation?: "sum" | "average" | "division" | "min" | "max";
  display_as?: "ratio" | "percent" | "per-n";
  unit_scale?: number | null;
  filter: Record<string, unknown>;
};

export type CustomCalculation = Required<CustomCalculationDefinition> & {
  unit_scale: number;
  token: string;
  cost_report_tokens: string[];
  is_read_only: boolean;
  created_at: string;
  updated_at: string;
};

type CustomCalculationApi = {
  "/v2/custom_calculations": {
    GET: {
      request: { page?: number; limit?: number };
      response: { custom_calculations: CustomCalculation[]; links?: { next?: string | null } };
    };
    POST: { request: CustomCalculationDefinition; response: CustomCalculation };
  };
} & {
  [P in `/v2/custom_calculations/${ReturnType<typeof pathEncode>}`]: {
    GET: { request: Record<string, never>; response: CustomCalculation };
    PUT: {
      request: Partial<CustomCalculationDefinition> & { cost_report_tokens?: string[] | null };
      response: CustomCalculation;
    };
    DELETE: { request: Record<string, never>; response: undefined };
  };
};

// Core accepts null as an instruction to leave attachments unchanged.
export type CostReportUpdateRequest = Omit<ClientCostReportUpdate, "custom_calculation_tokens"> & {
  custom_calculation_tokens?: string[] | null;
};

export type AIUsageReport = {
  token: string;
  title: string;
  workspace_token: string;
  created_by_token?: string | null;
  created_at: string;
  group_by: string;
  date_interval: string;
  start_date: string | null;
  end_date: string | null;
  bin_minutes: number;
  y_axis: string;
  chart_kind: string;
  filter: Record<string, unknown>;
};

type AIUsageApi = {
  "/v2/ai_usage": {
    GET: {
      request: {
        ai_usage_report_token?: string;
        workspace_token?: string;
        group_by?: string;
        date_interval?: "today" | "last_3_days" | "last_7_days";
        start_date?: string;
        end_date?: string;
        timezone?: string;
        bin_minutes?: 15 | 60 | 360 | 1440;
        include_chart?: boolean;
        filter?: string;
        sort?:
          | "spend"
          | "tokens"
          | "spans"
          | "cost_per_1m"
          | "cache_hit_rate"
          | "input_output_ratio"
          | "name"
          | "model";
        direction?: "asc" | "desc";
        page?: number;
        limit?: number;
      };
      response: {
        links?: { self?: string | null; next?: string | null; prev?: string | null };
        query: {
          group_by: string;
          start_date: string;
          end_date: string;
          date_interval: string;
          timezone: string;
          bin_minutes: number;
          filter: Record<string, unknown>;
        };
        metrics: {
          population: number;
          total_spend: number | null;
          total_usage: number;
          average_spend: number | null;
          average_cost: number | null;
          average_cache: number | null;
          average_ratio: number | null;
        };
        rows: Array<{
          name: string;
          model: string;
          model_providers: string[];
          serving_providers: string[];
          source_providers: string[];
          spend: number | null;
          usage: number;
          cost: number | null;
          cache: number | null;
          ratio: number | null;
          user?: string | null;
          pull_requests?: number | null;
          issues_completed?: number | null;
        }>;
        chart?: {
          series: string[];
          points: Array<{
            date: string;
            minute: number;
            timestamp: string;
            spend: Array<number | null>;
            usage: number[];
            cache: Array<number | null>;
            cost: Array<number | null>;
            ratio: Array<number | null>;
          }>;
        } | null;
      };
    };
  };
  "/v2/ai_usage/filters": {
    GET: {
      request: {
        workspace_token?: string;
        date_interval?: "today" | "last_3_days" | "last_7_days";
        start_date?: string;
        end_date?: string;
        timezone?: string;
        dimension?: string;
        q?: string;
        limit?: number;
      };
      response: {
        has_telemetry: boolean;
        truncated: boolean;
        filter_values: Record<string, string[]>;
        tag_keys: string[];
        tag_options: Record<string, string[]>;
      };
    };
  };
  "/v2/ai_usage_reports": {
    GET: {
      request: { q?: string; workspace_token?: string; page?: number; limit?: number };
      response: {
        links?: { self?: string | null; next?: string | null; prev?: string | null };
        ai_usage_reports: AIUsageReport[];
      };
    };
    POST: {
      request: {
        workspace_token: string;
        title: string;
        group_by?: string;
        filter?: string;
        date_interval?: "today" | "last_3_days" | "last_7_days" | "custom";
        start_date?: string;
        end_date?: string;
        bin_minutes?: 15 | 60 | 360 | 1440;
        y_axis?: "spend" | "usage" | "cost" | "cache" | "ratio";
        chart_kind?: "bar" | "line";
      };
      response: AIUsageReport;
    };
  };
} & {
  [P in `/v2/ai_usage_reports/${ReturnType<typeof pathEncode>}`]: {
    GET: { request: Record<string, never>; response: AIUsageReport };
    PUT: {
      request: {
        title?: string;
        group_by?: string;
        filter?: string;
        date_interval?: "today" | "last_3_days" | "last_7_days" | "custom";
        start_date?: string;
        end_date?: string;
        bin_minutes?: 15 | 60 | 360 | 1440;
        y_axis?: "spend" | "usage" | "cost" | "cache" | "ratio";
        chart_kind?: "bar" | "line";
      };
      response: AIUsageReport;
    };
    DELETE: { request: Record<string, never>; response: undefined };
  };
};

// Use the published client contract once it includes ranked business metric values.
type AdditionalApi = CustomCalculationApi &
  AIUsageApi & {
    [P in `/v2/business_metrics/${ReturnType<typeof pathEncode>}/ranked_values`]: {
      GET: {
        request: { start_date: string; end_date: string; top_labels: number };
        response: { months: string[]; monthly_totals: string[]; series: { label: string; amounts: string[] }[] };
      };
    };
  };

type CustomPath = keyof AdditionalApi;
export type Path = ClientPath | CustomPath;
export type SupportedMethods<P extends Path> = P extends CustomPath
  ? keyof AdditionalApi[P]
  : ClientMethods<Extract<P, ClientPath>>;
export type RequestBodyForPathAndMethod<P extends Path, M extends SupportedMethods<P>> = P extends CustomPath
  ? AdditionalApi[P][Extract<M, keyof AdditionalApi[P]>] extends { request: infer R }
    ? R
    : never
  : P extends `/v2/cost_reports/${ReturnType<typeof pathEncode>}`
    ? M extends "PUT"
      ? CostReportUpdateRequest
      : ClientRequest<Extract<P, ClientPath>, Extract<M, ClientMethods<Extract<P, ClientPath>>>>
    : ClientRequest<Extract<P, ClientPath>, Extract<M, ClientMethods<Extract<P, ClientPath>>>>;
export type ResponseBodyForPathAndMethod<P extends Path, M extends SupportedMethods<P>> = P extends CustomPath
  ? AdditionalApi[P][Extract<M, keyof AdditionalApi[P]>] extends { response: infer R }
    ? R
    : never
  : ClientResponse<Extract<P, ClientPath>, Extract<M, ClientMethods<Extract<P, ClientPath>>>>;
