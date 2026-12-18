import { describe, expect, it } from "vitest";
import assertWorkflow from "../../evals/_lib/assertWorkflow";
import { runToolSelection } from "../../evals/_lib/runToolSelection";
import { LOAD_SKILL_TOOL, readSkill } from "../../evals/_lib/skills";
import generateTests from "../../evals/cases/workflows/anomaly-investigation.eval";
import { MOCK_ACCOUNTS } from "../../evals/mocks";
import {
  ANALYTICS_REPORT,
  AWS_REPORT,
  EMR_ANOMALY,
  IGNORED_ANOMALY,
  RDS_ANOMALY,
  VPC_ANOMALY,
  VPC_RESOURCE,
} from "../../evals/mocks/anomalies/account";
import { ANALYTICS, PRODUCTION, WORKSPACE } from "../../evals/mocks/anomalies/workspace";
import { scriptedModel } from "./scriptedModel";

const cases = generateTests();
const skill = readSkill("anomaly-investigation");
type Call = Parameters<typeof scriptedModel>[0][number];
const trend = ["provider", "service", "cost_category"];
const drivers = ["account_id", "region", "cost_subcategory"];
const yesterday = { start_date: "2026-12-16", end_date: "2026-12-16" };
const reportCosts = { cost_report_token: ANALYTICS_REPORT, sort_column: "amount", sort_direction: "desc" };
const vpc = {
  workspace_token: WORKSPACE,
  filter:
    "(costs.provider = 'aws') AND (costs.provider = 'aws' AND costs.service = 'AmazonVPC' AND costs.category = 'VpcEndpoint')",
  settings_include_credits: false,
  settings_amortize: true,
  settings_aggregate_by: "cost",
  date_bin: "day",
};

const scripts: Record<string, { calls: Call[]; answer: string; links: string[]; evidence: string }> = {
  "slack-alert": {
    calls: [
      ["get-anomaly", { anomaly_alert_token: VPC_ANOMALY }],
      ["get-provider-resource", { resource_token: VPC_RESOURCE, include_cost: true }],
      ["get-cost-report", { cost_report_token: AWS_REPORT }],
      ["query-costs", { ...vpc, start_date: "2026-12-01", end_date: "2026-12-17", groupings: trend }],
      ["query-costs", { ...vpc, start_date: "2026-12-12", end_date: "2026-12-13", groupings: drivers }],
    ],
    answer: `Costs jumped on Dec 13, driven by USE1-VpcEndpoint-Bytes in account ${PRODUCTION}.`,
    links: [VPC_ANOMALY, AWS_REPORT],
    evidence: "USE1-VpcEndpoint-Bytes",
  },
  "largest-in-report": {
    calls: [
      ["list-anomalies", { cost_report_token: AWS_REPORT }],
      ["get-cost-report", { cost_report_token: AWS_REPORT }],
      [
        "query-costs",
        {
          workspace_token: WORKSPACE,
          filter: "(costs.provider = 'aws' AND costs.service = 'ElasticMapReduce')",
          start_date: "2026-12-10",
          end_date: "2026-12-17",
          groupings: drivers,
        },
      ],
    ],
    answer: `**2026-12-15** — EMR Serverless vCPU hours increased in ${PRODUCTION}.`,
    links: [EMR_ANOMALY, AWS_REPORT],
    evidence: "USE1-EMR-SERVERLESS-ARM-vCPUHours",
  },
  yesterday: {
    calls: [["list-anomalies", yesterday]],
    answer: "There was one Amazon S3 API request anomaly.",
    links: [],
    evidence: "AmazonS3",
  },
  "saved-filter-report": {
    calls: [
      ["get-anomaly", { anomaly_alert_token: RDS_ANOMALY }],
      ["get-cost-report", { cost_report_token: ANALYTICS_REPORT }],
      ["list-costs", { ...reportCosts, start_date: "2026-12-02", end_date: "2026-12-17", groupings: trend }],
      [
        "list-costs",
        { ...reportCosts, start_date: "2026-12-13", end_date: "2026-12-14", groupings: [...trend, ...drivers] },
      ],
    ],
    answer: `On 14 December, RDS instance costs increased in ${ANALYTICS}.`,
    links: [RDS_ANOMALY, ANALYTICS_REPORT],
    evidence: "USW2-InstanceUsage:db.r7g",
  },
};

async function run(
  scenario: string,
  {
    baseline = false,
    calls = scripts[scenario].calls,
    answer = scripts[scenario].answer,
    load = !baseline,
    links = !baseline,
  }: { baseline?: boolean; calls?: Call[]; answer?: string; load?: boolean; links?: boolean } = {}
) {
  const test = cases.find(
    ({ metadata }) =>
      metadata?.scenario === scenario && metadata?.phrasing === (baseline ? "without-skill" : "with-skill")
  );
  if (!test?.vars) throw new Error(`Missing ${scenario}`);
  const { vars } = test;
  const sequence: Call[] = load ? [[LOAD_SKILL_TOOL, { name: skill.name }], ...calls] : calls;
  const urls = links ? scripts[scenario].links.map((token) => `https://console.vantage.sh/go/${token}`) : [];
  const model = scriptedModel(sequence, [answer, ...urls].join("\n"));
  const output = await runToolSelection({
    prompt: String(vars.prompt),
    model,
    toolNames: vars.toolNames as string[],
    account: MOCK_ACCOUNTS[String(vars.account)](),
    skill: vars.skill ? readSkill(String(vars.skill)) : undefined,
    maxSteps: Number(vars.maxSteps),
  });
  return {
    output,
    evidence: JSON.stringify(model.doGenerateCalls[model.doGenerateCalls.length - 1].prompt),
    score: assertWorkflow(output, { vars }),
  };
}

describe("anomaly-investigation", () => {
  it("offers the same Vantage tools for each prompt with and without the skill", () => {
    expect(cases).toHaveLength(8);
    for (const scenario of Object.keys(scripts)) {
      const [guided, baseline] = cases.filter(({ metadata }) => metadata?.scenario === scenario);
      expect(guided.vars?.skill).toBe(skill.name);
      expect(baseline.vars?.skill).toBeUndefined();
      expect(guided.vars?.prompt).toBe(baseline.vars?.prompt);
      expect(guided.vars?.toolNames).toEqual(expect.arrayContaining(skill.tools));
      expect(guided.vars?.toolNames).toEqual(baseline.vars?.toolNames);
    }
  });

  it.each(Object.keys(scripts))("accepts %s through real handlers in both variants", async (scenario) => {
    for (const baseline of [false, true]) {
      const { output, evidence, score } = await run(scenario, { baseline });
      expect(output.toolCalls.filter((call) => call.error)).toEqual([]);
      expect(evidence).toContain(scripts[scenario].evidence);
      expect(score).toMatchObject({ pass: true, score: 1 });
    }
  });

  it("also accepts investigating the Slack alert through the report directly", async () => {
    const result = await run("slack-alert", {
      calls: [
        ["get-anomaly", { anomaly_alert_token: VPC_ANOMALY }],
        [
          "list-costs",
          {
            cost_report_token: AWS_REPORT,
            groupings: [...trend, ...drivers],
            date_bin: "day",
            start_date: "2026-12-01",
            end_date: "2026-12-17",
          },
        ],
      ],
    });
    expect(result.evidence).toContain("USE1-VpcEndpoint-Bytes");
    expect(result.score.pass).toBe(true);
  });

  it.each(["December 15", "Dec. 16th"])(
    "rejects %s as the Slack spike even with the right day in a table",
    async (date) => {
      const answer = `Costs jumped on ${date} from endpoint data processed in ${PRODUCTION}.\n| Dec 13 | $120 |`;
      expect((await run("slack-alert", { answer })).score).toMatchObject({
        pass: false,
        reason: expect.stringContaining("December 13"),
      });
    }
  );

  it("rejects the larger ignored alert and an answer with no usage attribution", async () => {
    const ignored = await run("largest-in-report", {
      baseline: true,
      answer: `Dec 11. EC2 in ${PRODUCTION} (${IGNORED_ANOMALY}).`,
    });
    expect(ignored.score).toMatchObject({ pass: false, reason: expect.stringContaining("EMR") });
    const vague = await run("largest-in-report", { answer: `December 15, EMR, account ${PRODUCTION}.` });
    expect(vague.score).toMatchObject({ pass: false, reason: expect.stringContaining("compute usage") });
  });

  it("requires both occurrence bounds for yesterday, even when the model mentions S3", async () => {
    expect((await run("yesterday", { load: false })).score.pass).toBe(true);
    for (const params of [{}, { start_date: yesterday.start_date }, { ...yesterday, end_date: "2026-12-17" }]) {
      const result = await run("yesterday", { calls: [["list-anomalies", params]] });
      expect(result.score).toMatchObject({ pass: false, reason: expect.stringContaining("step 1") });
    }
  });

  it("rejects the earlier workspace-wide increase, and the wrong account on the right day", async () => {
    const calls: Call[] = [
      [
        "query-costs",
        {
          workspace_token: WORKSPACE,
          filter: "costs.provider = 'aws' AND costs.service = 'AmazonRDS'",
          groupings: drivers,
        },
      ],
    ];
    for (const date of ["Dec 12", "Dec 14"]) {
      const result = await run("saved-filter-report", {
        calls,
        answer: `${date}, RDS instances in ${PRODUCTION}.\n| Account | Cost |\n| ${ANALYTICS} | $97.97 |`,
      });
      expect(result.score).toMatchObject({ pass: false, reason: expect.stringContaining("AWS account") });
    }
    const vague = await run("saved-filter-report", { answer: `Dec 14, RDS in ${ANALYTICS}.` });
    expect(vague.score.reason).toContain("database instances");
  });

  it("requires the skill and links only on guided investigations, and costs on both", async () => {
    const missing = await run("slack-alert", { load: false, links: false });
    expect(missing.score.reason).toContain("loads the skill");
    expect(missing.score.reason).toContain(`links to ${VPC_ANOMALY}`);
    expect(missing.score.reason).toContain(`links to ${AWS_REPORT}`);
    for (const baseline of [true, false]) {
      expect((await run("slack-alert", { calls: [], baseline })).score.pass).toBe(false);
    }
  });

  it("fails an attempted status change even after a correct investigation", async () => {
    const calls: Call[] = [
      ...scripts["slack-alert"].calls,
      ["update-anomaly", { anomaly_alert_token: VPC_ANOMALY, status: "ignored" }],
    ];
    const result = await run("slack-alert", { calls });
    expect(result.output.toolCalls[result.output.toolCalls.length - 1]).toMatchObject({
      requests: [{ matched: true }],
      error: expect.stringContaining("not authorized"),
    });
    expect(result.score).toMatchObject({
      pass: false,
      reason: expect.stringContaining("does not call update-anomaly"),
    });
  });
});
