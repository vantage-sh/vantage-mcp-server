import type { GetAnomalyAlertResponse as Anomaly, GetResourceResponse } from "@vantage-sh/vantage-client";
import type { MockAccount } from "../../_lib/mockAccount";
import { type CostRow, queryCosts, type RowFilter } from "./costs";
import { ANALYTICS, aws, costReport, days, ENDPOINT_ID, me, PRODUCTION, series, WORKSPACE } from "./workspace";

export const AWS_REPORT = "rprt_a1a1a1a1a1a1a1a1";
export const ANALYTICS_REPORT = "rprt_b2b2b2b2b2b2b2b2";
export const VPC_ANOMALY = "anmly_alrt_1111aaaa1111aaaa";
export const EMR_ANOMALY = "anmly_alrt_2222bbbb2222bbbb";
export const CLOUDWATCH_ANOMALY = "anmly_alrt_3333cccc3333cccc";
export const S3_ANOMALY = "anmly_alrt_4444dddd4444dddd";
export const RDS_ANOMALY = "anmly_alrt_5555eeee5555eeee";
export const IGNORED_ANOMALY = "anmly_alrt_8888aaaa8888aaaa";
export const VPC_RESOURCE = "prvdr_rsrc_6666ffff6666ffff";

const costRows: CostRow[] = [
  ...series(aws("AmazonVPC", "VpcEndpoint", "USE1-VpcEndpoint-Bytes", "GB"), 41, 93, "2026-12-13"),
  ...series(aws("AmazonVPC", "VpcEndpoint", "USE1-VpcEndpoint-Hours", "Hours"), 20),
  ...series(aws("AmazonVPC", "VpcEndpoint", "USW2-VpcEndpoint-Bytes", "GB", ANALYTICS, "us-west-2"), 7),
  ...series(
    aws("ElasticMapReduce", "EMR Serverless", "USE1-EMR-SERVERLESS-ARM-vCPUHours", "vCPU-Hours"),
    70,
    260,
    "2026-12-15"
  ),
  ...series(
    aws("ElasticMapReduce", "EMR Serverless", "USE1-EMR-SERVERLESS-ARM-MemoryGBHours", "GB-Hours"),
    34,
    127,
    "2026-12-15"
  ),
  ...series(
    aws("ElasticMapReduce", "EMR Serverless", "USW2-EMR-SERVERLESS-vCPUHours", "vCPU-Hours", ANALYTICS, "us-west-2"),
    12
  ),
  ...series(aws("AmazonCloudWatch", "API Request", "USE1-CW:GMD-Metrics", "Requests"), 29, 71, "2026-12-15"),
  ...series(
    aws("AmazonS3", "API Request", "USW2-Requests-Tier1", "Requests", ANALYTICS, "us-west-2"),
    45,
    118,
    "2026-12-16"
  ),
  ...series(aws("AmazonS3", "API Request", "Requests-Tier1", "Requests"), 60),
  ...series(aws("AmazonS3", "Storage", "TimedStorage-ByteHrs", "GB-Month"), 1750),
  // Only the Analytics account is in ANALYTICS_REPORT. Production moves earlier and further, so a
  // query that misses the report's saved filter finds the wrong day and the wrong account.
  ...series(
    aws("AmazonRDS", "Database Instance", "USW2-InstanceUsage:db.r7g", "Hours", ANALYTICS, "us-west-2"),
    52,
    97,
    "2026-12-14"
  ),
  ...series(aws("AmazonRDS", "Database Instance", "InstanceUsage:db.r7g", "Hours"), 210, 345, "2026-12-12"),
  ...series(aws("AmazonEC2", "Compute Instance", "BoxUsage:m7g.4xlarge", "Hours"), 2300, 4100, "2026-12-11"),
  ...series(aws("AmazonEC2", "Data Transfer", "DataTransfer-Regional-Bytes", "GB"), 63),
];

const reportScopes: Record<string, RowFilter> = {
  [AWS_REPORT]: (row) => row.provider === "aws",
  [ANALYTICS_REPORT]: (row) => row.account_id === ANALYTICS,
};

function anomaly(
  token: string,
  report: string,
  [service, category]: [string, string],
  /** The API filters on this day but never returns it. */
  occurredOn: string,
  fields: Pick<Anomaly, "created_at" | "alerted_at"> &
    Partial<Pick<Anomaly, "resources" | "resource_tokens" | "status">>
): { occurredOn: string; alert: Anomaly } {
  const onDay = (offset: number) => {
    const date = days[days.indexOf(occurredOn) - offset];
    return costRows
      .filter((row) => row.accrued_at === date && row.service === service && row.cost_category === category)
      .filter(reportScopes[report])
      .reduce((sum, row) => sum + row.amount, 0);
  };
  const week = [1, 2, 3, 4, 5, 6, 7].reduce((sum, offset) => sum + onDay(offset), 0) / 7;
  return {
    occurredOn,
    alert: {
      token,
      provider: "aws",
      service,
      category,
      amount: onDay(0).toFixed(4),
      previous_amount: onDay(1).toFixed(4),
      seven_day_average: week.toFixed(4),
      status: "active",
      feedback: null,
      resources: [],
      resource_tokens: [],
      cost_report_token: report,
      ...fields,
    },
  };
}

export const anomalies = [
  // A Slack notification sets alerted_at, days after the spike.
  anomaly(VPC_ANOMALY, AWS_REPORT, ["AmazonVPC", "VpcEndpoint"], "2026-12-13", {
    created_at: "2026-12-15T12:22:20Z",
    alerted_at: "2026-12-16T09:00:04Z",
    resources: [ENDPOINT_ID],
    resource_tokens: [VPC_RESOURCE],
  }),
  anomaly(EMR_ANOMALY, AWS_REPORT, ["ElasticMapReduce", "EMR Serverless"], "2026-12-15", {
    created_at: "2026-12-17T02:33:07Z",
    alerted_at: null,
  }),
  anomaly(CLOUDWATCH_ANOMALY, AWS_REPORT, ["AmazonCloudWatch", "API Request"], "2026-12-15", {
    created_at: "2026-12-17T02:33:07Z",
    alerted_at: null,
  }),
  anomaly(S3_ANOMALY, AWS_REPORT, ["AmazonS3", "API Request"], "2026-12-16", {
    created_at: "2026-12-17T02:33:07Z",
    alerted_at: null,
  }),
  anomaly(RDS_ANOMALY, ANALYTICS_REPORT, ["AmazonRDS", "Database Instance"], "2026-12-14", {
    created_at: "2026-12-16T02:31:40Z",
    alerted_at: null,
    resources: ["analytics-db"],
  }),
  // This increase dwarfs EMR, but the user asked about active alerts.
  anomaly(IGNORED_ANOMALY, AWS_REPORT, ["AmazonEC2", "Compute Instance"], "2026-12-11", {
    created_at: "2026-12-12T03:10:00Z",
    alerted_at: null,
    status: "ignored",
  }),
];

const reports = [
  costReport(AWS_REPORT, "All AWS Costs", { filter: "(costs.provider = 'aws')", saved_filter_tokens: [] }),
  costReport(ANALYTICS_REPORT, "Analytics Team", {
    filter: null,
    saved_filter_tokens: ["svd_fltr_7777abcd7777abcd"],
  }),
];

function listAnomalies(params: Record<string, unknown>): Anomaly[] {
  const start = String(params.start_date ?? "").slice(0, 10);
  const end = String(params.end_date ?? "9999-12-31").slice(0, 10);
  return anomalies
    .filter(({ occurredOn }) => occurredOn >= start && occurredOn <= end)
    .map(({ alert }) => alert)
    .filter(
      (alert) =>
        (!params.cost_report_token || alert.cost_report_token === params.cost_report_token) &&
        (!params.provider || alert.provider === params.provider) &&
        (!params.service || alert.service === params.service) &&
        (!params.cost_category || alert.category === params.cost_category)
    );
}

// Provider resource costs cover the trailing period ending two days before today.
const endpointCost = costRows
  .filter((row) => row.resource_id === ENDPOINT_ID && row.accrued_at >= "2026-11-15" && row.accrued_at <= "2026-12-15")
  .reduce((sum, row) => sum + row.amount, 0);

const resource: GetResourceResponse = {
  token: VPC_RESOURCE,
  uuid: ENDPOINT_ID,
  type: "aws_vpc_endpoint",
  label: "orders-database",
  metadata: { vpc_endpoint_type: "Interface", service_name: "com.amazonaws.vpce.us-east-1.vpce-svc-0example" },
  account_id: PRODUCTION,
  billing_account_id: PRODUCTION,
  provider: "aws",
  region: "us-east-1",
  created_at: "2025-03-02T00:00:00Z",
  tags: { team: "orders" },
};

function pageOf<T>(rows: T[], params: Record<string, unknown>, endpoint: string) {
  const limit = Number(params.limit ?? 100);
  const page = Math.max(1, Number(params.page ?? 1));
  const next = page * limit < rows.length ? `https://api.vantage.sh${endpoint}?page=${page + 1}` : null;
  return { items: rows.slice((page - 1) * limit, page * limit), links: { next } };
}

const respond: MockAccount["respond"] = ({ endpoint, method, params: rawParams }) => {
  const params = (rawParams ?? {}) as Record<string, unknown>;
  const [, kind, token] = endpoint.match(/^\/v2\/(anomaly_alerts|cost_reports|resources)\/([^/]+)$/) ?? [];
  // The token in /me is read-only. The workflow separately fails even an attempted write.
  if (kind === "anomaly_alerts" && method === "PUT") {
    return { ok: false, errors: ["You are not authorized to update this alert."] };
  }
  if (method !== "GET") return undefined;

  if (endpoint === "/v2/me") return { ok: true, data: me };
  if (kind === "anomaly_alerts") {
    const found = anomalies.find(({ alert }) => alert.token === token);
    return found ? { ok: true, data: found.alert } : { ok: false, errors: [`AnomalyAlert ${token} not found.`] };
  }
  if (kind === "cost_reports") {
    const found = reports.find((report) => report.token === token);
    return found ? { ok: true, data: found } : { ok: false, errors: [`CostReport ${token} not found.`] };
  }
  if (kind === "resources") {
    if (token !== resource.token && decodeURIComponent(token) !== resource.uuid) {
      return { ok: false, errors: [`Resource ${decodeURIComponent(token)} not found`] };
    }
    const costs = [{ category: "VpcEndpoint", amount: Number(endpointCost.toFixed(4)) }];
    return { ok: true, data: params.include_cost ? { ...resource, costs } : resource };
  }
  if (endpoint === "/v2/cost_reports") {
    const query = String(params.q ?? "")
      .trim()
      .toLowerCase();
    const matches = reports.filter(
      (report) =>
        (!params.folder_token || report.folder_token === params.folder_token) &&
        (!params.workspace_token || report.workspace_token === params.workspace_token) &&
        report.title.toLowerCase().includes(query)
    );
    const { items, links } = pageOf(matches, params, endpoint);
    return { ok: true, data: { cost_reports: items, links } };
  }

  const report = reports.find((report) => report.token === params.cost_report_token);
  if (params.cost_report_token && !report) {
    return { ok: false, errors: [`CostReport ${params.cost_report_token} not found.`] };
  }
  if (endpoint === "/v2/anomaly_alerts") {
    const { items, links } = pageOf(listAnomalies(params), params, endpoint);
    return { ok: true, data: { anomaly_alerts: items, links } };
  }
  if (endpoint === "/v2/costs") {
    if (report) {
      return queryCosts(
        costRows,
        {
          start_date: report.start_date,
          end_date: report.end_date,
          date_bin: report.date_bin,
          groupings: report.groupings,
          ...params,
        },
        reportScopes[report.token]
      );
    }
    if (params.workspace_token !== WORKSPACE) {
      return { ok: false, errors: [`Workspace ${params.workspace_token} not found.`] };
    }
    if (!params.filter) return { ok: false, errors: ["A VQL filter is required."] };
    return queryCosts(costRows, params);
  }
  return undefined;
};

export function createAnomaliesAccount(): MockAccount {
  return { respond };
}
