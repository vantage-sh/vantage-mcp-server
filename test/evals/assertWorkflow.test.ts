import { describe, expect, it } from "vitest";
import assertWorkflow, {
  scoreWorkflow as scoreRun,
  type WorkflowExpectation,
  type WorkflowRun,
} from "../../evals/_lib/assertWorkflow";

const skill = "anomaly-investigation";
const load = { toolName: "load-skill", input: { name: skill } };
const call = (toolName: string, params = {}, rest = {}) => ({
  toolName,
  input: {},
  requests: [{ endpoint: "/v2/x", method: "GET", params, matched: true }],
  ...rest,
});

/** Scores a run that finished on its own, unless the run says otherwise. */
const scoreWorkflow = (run: WorkflowRun, expected: WorkflowExpectation) =>
  scoreRun({ finishReason: "stop", ...run }, expected);

describe("scoreWorkflow answers and skills", () => {
  const expected: WorkflowExpectation = {
    answer: [
      { label: "names the day", matches: "dec 13" },
      { label: "links to the alert", matches: "/go/a", skillOnly: true },
    ],
    forbiddenTools: ["update-anomaly"],
  };
  const text = "Costs jumped on Dec 13. https://console.vantage.sh/go/a";
  const get = call("get-anomaly");

  it("passes a right answer whatever route it took", () => {
    expect(scoreWorkflow({ calls: [load, get], text, skill }, expected)).toMatchObject({ pass: true, score: 1 });
  });

  it("fails when the skill is loaded late, or a different skill is loaded", () => {
    const late = scoreWorkflow({ calls: [get, load], text, skill }, expected);
    expect(late).toMatchObject({ pass: false, reason: expect.stringContaining("loads the skill before") });
    const other = { ...load, input: { name: "other" } };
    expect(scoreWorkflow({ calls: [other, get], text, skill }, expected).pass).toBe(false);
    expect(scoreWorkflow({ calls: [get], text, skill }, { ...expected, skillOptional: true }).pass).toBe(true);
  });

  it("fails when the skill is loaded in the same turn as the first Vantage call", () => {
    const sameTurn = [
      { ...load, turn: 0 },
      { ...get, turn: 0 },
    ];
    expect(scoreWorkflow({ calls: sameTurn, text, skill }, expected).reason).toContain("loads the skill before");
    const nextTurn = [sameTurn[0], { ...get, turn: 1 }];
    expect(scoreWorkflow({ calls: nextTurn, text, skill }, expected).pass).toBe(true);
  });

  it("fails a run that was cut off, even if its last words match", () => {
    const cutOff = scoreWorkflow({ calls: [get], text, finishReason: "tool-calls" }, expected);
    expect(cutOff).toMatchObject({ pass: false, reason: expect.stringContaining("finishes with an answer") });
  });

  it("holds runs without the skill to the facts only", () => {
    expect(scoreWorkflow({ calls: [get], text: "Costs jumped on Dec 13." }, expected).pass).toBe(true);
    expect(scoreWorkflow({ calls: [get], text: "Costs jumped on Dec 16." }, expected).reason).toContain(
      "names the day"
    );
  });

  it("fails forbidden calls, unmodeled requests and missing answers", () => {
    const reason = (calls: (typeof get)[], answer = text) => scoreWorkflow({ calls, text: answer }, expected).reason;
    expect(reason([call("update-anomaly")])).toContain("does not call update-anomaly");
    expect(reason([call("get-anomaly", {}, { requests: [{ ...get.requests[0], matched: false }] })])).toContain(
      "modeled by the mock account"
    );
    expect(reason([get], "")).toContain("ended without an answer");
  });
});

describe("scoreWorkflow steps", () => {
  const expected: WorkflowExpectation = {
    steps: [
      { tools: ["query-costs", "list-costs"] },
      { tools: ["create-cost-report"], checks: [{ param: "title", matches: "EC2" }] },
      { tools: ["update-dashboard"] },
    ],
  };
  const create = call("create-cost-report", { title: "EC2" });
  const score = (calls: { toolName: string }[]) => scoreWorkflow({ calls, text: "Done." }, expected);

  it("allows either tool for a step, and other calls around the steps", () => {
    const calls = [call("get-myself"), call("list-costs"), create, call("get-dashboard"), call("update-dashboard")];
    expect(score(calls)).toMatchObject({ pass: true, score: 1 });
  });

  it("names the first step that was skipped, out of order or wrong", () => {
    expect(score([create, call("query-costs"), call("update-dashboard")]).reason).toContain("step 2");
    expect(score([call("query-costs"), call("create-cost-report"), call("update-dashboard")]).reason).toContain(
      "step 2"
    );
    expect(score([create, call("update-dashboard")]).reason).toContain("step 1");
  });

  it("does not count a step made in the same turn as the one it depends on", () => {
    const inTurns = (...turns: number[]) =>
      [call("query-costs"), create, call("update-dashboard")].map((made, index) => ({ ...made, turn: turns[index] }));
    expect(score(inTurns(0, 0, 1)).reason).toContain("step 2");
    expect(score(inTurns(0, 1, 2)).pass).toBe(true);
  });

  it("does not count a failed call, but accepts a retry", () => {
    const failed = { ...create, error: "bad filter" };
    expect(score([call("query-costs"), failed, call("update-dashboard")]).pass).toBe(false);
    expect(score([call("query-costs"), failed, create, call("update-dashboard")]).pass).toBe(true);
  });
});

describe("scoreWorkflow state", () => {
  const expected: WorkflowExpectation = {
    state: [
      { label: "has one new report", path: "created.length", equals: 1 },
      { label: "keeps the chart", path: "dashboards.d1.widgets", includes: "a chart" },
    ],
  };
  const output = (state?: unknown) => ({ toolCalls: [], text: "Done.", finishReason: "stop", state });

  it("reads the account left behind by the run", () => {
    const state = { created: ["x"], dashboards: { d1: { widgets: ["a chart", "b kpi"] } } };
    expect(assertWorkflow(output(state), { vars: { expect: expected } }).pass).toBe(true);
    expect(assertWorkflow(JSON.stringify(output(state)), { vars: { expect: expected } }).pass).toBe(true);
    const dropped = { ...state, dashboards: { d1: { widgets: ["b kpi"] } } };
    expect(assertWorkflow(output(dropped), { vars: { expect: expected } }).reason).toContain(
      "Failed: account: keeps the chart."
    );
  });

  it("fails when the account reports no state", () => {
    expect(assertWorkflow(output(), { vars: { expect: expected } }).pass).toBe(false);
  });
});
