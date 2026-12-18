import { buildWorkflowCases } from "../../_lib/buildWorkflowCases";
import {
  ANALYTICS_REPORT,
  AWS_REPORT,
  EMR_ANOMALY,
  RDS_ANOMALY,
  S3_ANOMALY,
  VPC_ANOMALY,
} from "../../mocks/anomalies/account";
import { ANALYTICS, PRODUCTION } from "../../mocks/anomalies/workspace";

// Investigations ask for the spike date first. Matching anywhere would also pass a wrong
// notification date in the summary followed by a table containing every day in the window.
function spikeDate(day: number) {
  const date = (d: string) =>
    String.raw`(?:\bDec(?:ember)?\.?\s+${d}(?:th)?\b|\b${d}(?:th)?\s+Dec\w*|\b2026-12-${d}\b|\b12/${d}\b)`;
  return {
    label: `gives December ${day} as the spike date`,
    matches: String.raw`^(?:(?!${date("\\d{1,2}")})[\s\S])*${date(String(day))}`,
  };
}

function account(id: string) {
  // The other account can appear in the breakdown even when it didn't drive the spike.
  return {
    label: "identifies the AWS account driving the increase",
    matches: String.raw`^(?:(?!\b\d{12}\b)[\s\S])*\b${id}\b`,
  };
}

function consoleLink(token: string) {
  return {
    label: `links to ${token}`,
    matches: String.raw`https://console\.vantage\.sh/go/${token}\b`,
    skillOnly: true,
  };
}

const readOnly = { forbiddenTools: ["update-anomaly"] };
// Require evidence for attribution, leaving the model free to use either cost tool.
const investigation = { ...readOnly, steps: [{ tools: ["query-costs", "list-costs"] }] };

export default function generateTests() {
  return buildWorkflowCases({
    workflow: "anomaly-investigation",
    skill: "anomaly-investigation",
    account: "anomalies",
    tools: ["get-myself", "update-anomaly"],
    maxSteps: 14,
    scenarios: [
      {
        // The spike was recorded two days later and the Slack notification went out a day after that.
        scenario: "slack-alert",
        input: `Today is December 17, 2026. Vantage sent this cost anomaly to Slack: ${VPC_ANOMALY}. Can you investigate? Start with the date costs jumped, then tell me which AWS account and usage type drove it.`,
        answer: [
          spikeDate(13),
          account(PRODUCTION),
          {
            label: "identifies endpoint data processing",
            matches: "bytes|data process|processed data|traffic|data volume",
          },
          consoleLink(VPC_ANOMALY),
          consoleLink(AWS_REPORT),
        ],
        ...investigation,
      },
      {
        // The largest increase is ignored. The largest active alert has no notification date.
        scenario: "largest-in-report",
        input: `Today is December 17, 2026. Investigate the biggest active cost anomaly in our Cost Report ${AWS_REPORT}. Lead with the spike date. Which service, account and usage drove the increase?`,
        answer: [
          spikeDate(15),
          { label: "picks the EMR anomaly", matches: "EMR|Elastic MapReduce" },
          account(PRODUCTION),
          { label: "identifies the increase in compute usage", matches: "v?CPU|compute hours|processor hours" },
          consoleLink(EMR_ANOMALY),
          consoleLink(AWS_REPORT),
        ],
        ...investigation,
      },
      {
        // Listing is sufficient. The returned alerts omit occurrence dates, so the bounds matter.
        scenario: "yesterday",
        input: "Today is December 17, 2026. Show me the cost anomalies in Vantage that happened yesterday.",
        skillOptional: true,
        steps: [
          {
            tools: ["list-anomalies"],
            checks: [
              { param: "start_date", equals: "2026-12-16" },
              { param: "end_date", equals: "2026-12-16" },
            ],
          },
        ],
        answer: [{ label: "lists the S3 anomaly", matches: `S3|${S3_ANOMALY}` }],
        ...readOnly,
      },
      {
        // Omitting the saved filter brings in a much larger, earlier rise in another account.
        scenario: "saved-filter-report",
        input: `Today is December 17, 2026. Why did costs spike for anomaly ${RDS_ANOMALY}? Give me the start date first, then the AWS account responsible and what changed.`,
        answer: [
          spikeDate(14),
          account(ANALYTICS),
          { label: "attributes the change to database instances", matches: "instance|db\\.r7g" },
          consoleLink(RDS_ANOMALY),
          consoleLink(ANALYTICS_REPORT),
        ],
        ...investigation,
      },
    ],
  });
}
