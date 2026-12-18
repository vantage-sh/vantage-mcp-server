import { describe, expect, it } from "vitest";
import assertScenario, { type ScenarioExpectation, scoreScenario } from "../../evals/_lib/assertScenario";
import type { ToolCallRecord } from "../../evals/_lib/assertToolCalls";

function queryCostsCall(
  input: Record<string, unknown>,
  params: Record<string, string>,
  matched = true
): ToolCallRecord {
  return {
    toolName: "query-costs",
    input,
    requests: [{ endpoint: "/v2/costs", method: "GET", params, matched }],
  };
}

const categoryExpectation: ScenarioExpectation = {
  toolName: "query-costs",
  checks: [
    { arg: "filter", matches: "costs\\.category\\s*=" },
    { arg: "filter", notMatches: "cost_category" },
    { param: "groupings", includes: "cost_subcategory" },
    { param: "groupings", excludes: "subcategory" },
    { arg: "workspace_token", equals: "wrkspc_abc123" },
  ],
};

describe("scoreScenario", () => {
  it("passes when every check holds on the first target call", () => {
    const result = scoreScenario(
      [
        {
          toolName: "get-myself",
          input: {},
          requests: [{ endpoint: "/v2/me", method: "GET", params: {}, matched: true }],
        },
        queryCostsCall(
          {
            filter: "(costs.provider = 'aws' AND costs.category = 'Data Transfer')",
            groupings: ["subcategory"],
            workspace_token: "wrkspc_abc123",
          },
          { groupings: "cost_subcategory" }
        ),
      ],
      categoryExpectation
    );

    expect(result.pass).toBe(true);
    expect(result.score).toBe(1);
    expect(result.reason).toContain("get-myself → query-costs");
  });

  it("scores only the first target call and lists failed checks", () => {
    const result = scoreScenario(
      [
        queryCostsCall(
          {
            filter: "(costs.provider = 'aws' AND costs.cost_category = 'Data Transfer')",
            workspace_token: "wrkspc_abc123",
          },
          { groupings: "provider,service,region" }
        ),
        queryCostsCall(
          { filter: "(costs.provider = 'aws' AND costs.category = 'Data Transfer')", workspace_token: "wrkspc_abc123" },
          { groupings: "cost_subcategory" }
        ),
      ],
      categoryExpectation
    );

    expect(result.pass).toBe(false);
    expect(result.score).toBeCloseTo(2 / 5);
    expect(result.reason).toContain('arg filter {"matches"');
    expect(result.reason).toContain('param groupings {"includes":"cost_subcategory"}');
    expect(result.reason).toContain("Fixed on attempt 2");
  });

  it("reports when no retry fixed the first attempt", () => {
    const wrong = queryCostsCall(
      {
        filter: "(costs.provider = 'aws' AND costs.cost_category = 'Data Transfer')",
        workspace_token: "wrkspc_abc123",
      },
      { groupings: "cost_subcategory" }
    );
    const result = scoreScenario([wrong, wrong], categoryExpectation);

    expect(result.pass).toBe(false);
    expect(result.reason).toContain("Not fixed in 1 retry.");
  });

  it("omits the retry summary when the run stopped after the first attempt", () => {
    const wrong = queryCostsCall(
      {
        filter: "(costs.provider = 'aws' AND costs.cost_category = 'Data Transfer')",
        workspace_token: "wrkspc_abc123",
      },
      { groupings: "cost_subcategory" }
    );
    const result = scoreScenario([wrong], categoryExpectation);

    expect(result.pass).toBe(false);
    expect(result.reason).not.toMatch(/retr|Fixed on/);
  });

  it("fails when a request had no fixture, even if the checks pass", () => {
    const result = scoreScenario(
      [
        queryCostsCall(
          { filter: "(costs.provider = 'aws' AND costs.category = 'Data Transfer')", workspace_token: "wrkspc_abc123" },
          { groupings: "cost_subcategory" },
          false
        ),
      ],
      categoryExpectation
    );

    expect(result.pass).toBe(false);
    expect(result.score).toBeCloseTo(5 / 6);
    expect(result.reason).toMatch(/No fixture matched: GET \/v2\/costs/);
  });

  it("fails a first call that passes its checks but was rejected", () => {
    const rejected: ToolCallRecord = {
      toolName: "query-costs",
      input: { workspace_token: "wrkspc_abc123" },
      error: "sort_direction requires sort_column",
    };
    const result = scoreScenario([rejected], {
      toolName: "query-costs",
      checks: [{ arg: "workspace_token", equals: "wrkspc_abc123" }],
    });

    expect(result).toMatchObject({ pass: false, score: 0.5 });
    expect(result.reason).toContain("sort_direction requires sort_column");
  });

  it("does not count a second call in the same turn as a retry", () => {
    const input = {
      filter: "(costs.provider = 'aws' AND costs.category = 'Data Transfer')",
      workspace_token: "wrkspc_abc123",
    };
    const wrong = { ...queryCostsCall(input, { groupings: "region" }), turn: 0 };
    const good = queryCostsCall(input, { groupings: "cost_subcategory" });

    const parallel = scoreScenario([wrong, { ...good, turn: 0 }], categoryExpectation);
    expect(parallel.pass).toBe(false);
    expect(parallel.reason).not.toMatch(/Fixed|Not fixed/);
    expect(scoreScenario([wrong, { ...good, turn: 1 }], categoryExpectation).reason).toContain("Fixed on attempt 2");
  });

  it("does not count a retry that failed as a fix", () => {
    const input = {
      filter: "(costs.provider = 'aws' AND costs.category = 'Data Transfer')",
      workspace_token: "wrkspc_abc123",
    };
    const wrong = queryCostsCall(input, { groupings: "region" });
    const unmatched = queryCostsCall(input, { groupings: "cost_subcategory" }, false);
    const errored = { ...queryCostsCall(input, { groupings: "cost_subcategory" }), error: "Invalid date" };
    const good = queryCostsCall(input, { groupings: "cost_subcategory" });

    expect(scoreScenario([wrong, unmatched, errored], categoryExpectation).reason).toContain("Not fixed in 2 retries.");
    expect(scoreScenario([wrong, errored, good], categoryExpectation).reason).toContain("Fixed on attempt 3");
  });

  it("fails when the target is never called", () => {
    const result = scoreScenario([{ toolName: "list-costs", input: {} }], categoryExpectation, "Which workspace?");

    expect(result.pass).toBe(false);
    expect(result.reason).toMatch(/Never called query-costs\. Observed: list-costs/);
    expect(result.reason).toContain("Which workspace?");
  });
});

describe("assertScenario", () => {
  it("reads the expectation from vars", () => {
    const result = assertScenario(
      { toolCalls: [queryCostsCall({ workspace_token: "wrkspc_abc123" }, {})], text: "" },
      { vars: { expect: { toolName: "query-costs", checks: [{ arg: "workspace_token", equals: "wrkspc_abc123" }] } } }
    );
    expect(result.pass).toBe(true);
  });

  it("rejects cases without an expectation", () => {
    expect(assertScenario({ toolCalls: [], text: "" }, { vars: {} }).reason).toMatch(/vars\.expect/);
  });
});
