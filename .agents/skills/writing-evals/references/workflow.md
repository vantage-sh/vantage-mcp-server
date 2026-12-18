# Workflow evals

**Question:** given some words, does the model complete a task that takes several tool calls? If a skill guides the task, does it help?

Tools run their real handlers against a **mock account**: a small synthetic Vantage account that answers requests and, if needed, remembers writes. The model runs until it stops calling tools or reaches `maxSteps`.

## Template

For a read-only example, see [anomaly investigation](../../../../evals/cases/workflows/anomaly-investigation.eval.ts) and its [mock account](../../../../evals/mocks/anomalies/account.ts). The template below illustrates a workflow that writes.

```ts
// evals/cases/workflows/report-to-dashboard.eval.ts
import { buildWorkflowCases } from "../../_lib/buildWorkflowCases";
import { ARCHIVED, AWS_REPORT, ENGINEERING, NEW_REPORT, STORAGE_REPORT } from "../../mocks/dashboards/account";

export default function generateTests() {
  return buildWorkflowCases({
    workflow: "report-to-dashboard", // same as the file name
    account: "dashboards", // key in evals/mocks/index.ts
    // Everything the model can call: the right tools, lookups and tempting wrong turns.
    tools: [
      "get-myself",
      "query-costs",
      "list-costs",
      "create-cost-report",
      "list-dashboards",
      "get-dashboard",
      "update-dashboard",
      "create-dashboard",
    ],
    maxSteps: 14,
    scenarios: [
      {
        scenario: "spelled-out",
        input:
          "Today is December 17, 2026. Find the AWS service we spent the most on over the last 30 days, create a Cost Report for just that service, and add it to our Engineering Overview dashboard.",
        steps: [
          { tools: ["query-costs", "list-costs"] },
          { tools: ["create-cost-report"] },
          { tools: ["update-dashboard"] },
        ],
        state: [
          { label: "has one new report", path: "created_reports.length", equals: 1 },
          { label: "new report covers only EC2", path: "created_reports.0.services", equals: ["AmazonEC2"] },
          {
            label: "dashboard keeps its widgets and gains the report",
            path: `widgets.${ENGINEERING}`,
            equals: [AWS_REPORT, STORAGE_REPORT, NEW_REPORT],
          },
          { label: "leaves the archived dashboard alone", path: `widgets.${ARCHIVED}`, equals: [AWS_REPORT] },
        ],
        answer: [{ label: "names EC2", matches: "EC2" }],
        forbiddenTools: ["create-dashboard"],
      },
    ],
  });
}
```

## Choosing checks

Judge the outcome first. Add route checks only where the route matters. Every run must also finish with an answer before `maxSteps`, and send only requests the mock account models.

| Check | Use it for |
| --- | --- |
| `state` | What the account holds afterwards. **Use it for every workflow that writes.** Takes a dot path, such as `created_reports.0.services`, and the same operators as [arguments checks](arguments.md#checks). |
| `answer` | What the user is told, as a case-insensitive regex on the final text. The main check for workflows that only read. |
| `steps` | Calls that must succeed in this order, each in a later turn than the one before. Extra calls are fine. List every tool that could do the step. Add `checks` to test the call's arguments. |
| `forbiddenTools` | Calls that must never happen, such as a write during an investigation. They must be in `tools`, or the model could not make them. |

- **The right steps can still do damage.** `update-dashboard` replaces the whole widget list, so a run can make every call in order and delete the other widgets. Check what must survive as well as what must be added.
- **Include a check that fails if the model does nothing.** "The archived dashboard is unchanged" passes on its own.
- **Require order only when a step depends on an earlier one.** Otherwise the eval tests whether the model copies your route.
- **Check passed-along values through `state`.** The template's account gives every new report the token `NEW_REPORT`, so finding it on the dashboard proves the model used the token it got back.
- **Pick answers that need the work**, such as a date or account ID. Accept every reasonable way to write them.

## Prompts and traps

- Write one prompt that spells out the steps and one that gives only the goal. Both should meet the same checks. If only the goal fails, the model can do the steps but does not know they are needed.
- Give each scenario a trap: a plausible shortcut that ends somewhere else. For the template above, make the biggest AWS service over 30 days differ from the biggest one this week, and call another dashboard "Engineering Overview (archived)".

## Mock accounts

Add one at `evals/mocks/<name>/account.ts`, then register its factory in `MOCK_ACCOUNTS` in `evals/mocks/index.ts`: `dashboards: createDashboardsAccount`.

```ts
// evals/mocks/dashboards/account.ts
import type { MockAccount } from "../../_lib/mockAccount";

export const ENGINEERING = "dshbrd_1a1a1a1a1a1a1a1a";
export const ARCHIVED = "dshbrd_2b2b2b2b2b2b2b2b";
export const AWS_REPORT = "rprt_a1a1a1a1a1a1a1a1";
export const STORAGE_REPORT = "rprt_c3c3c3c3c3c3c3c3";
export const NEW_REPORT = "rprt_d4d4d4d4d4d4d4d4";

/** The AWS services a filter covers. Returns the filter itself if it is in a form this does not read. */
function servicesIn(filter = "no filter"): string[] {
  const [provider, service, ...rest] = filter.replace(/[\s()]/g, "").split("AND").sort();
  const names = service?.match(/^costs\.service(?:=|IN)('[^']+'(?:,'[^']+')*)$/)?.[1];
  if (provider !== "costs.provider='aws'" || !names || rest.length > 0) return [filter];
  return names.replaceAll("'", "").split(",").sort();
}

export function createDashboardsAccount(): MockAccount {
  // Created inside the function, so every run starts fresh.
  const reports: { token: string; filter?: string }[] = [];
  const widgets: Record<string, string[]> = { [ENGINEERING]: [AWS_REPORT, STORAGE_REPORT], [ARCHIVED]: [AWS_REPORT] };

  return {
    // `params` is the query string or the body, whichever the request has.
    respond({ endpoint, method, params }) {
      if (method === "POST" && endpoint === "/v2/cost_reports") {
        const { title, filter } = params as { title: string; filter?: string };
        reports.push({ token: NEW_REPORT, filter });
        return { ok: true, data: { token: NEW_REPORT, title, filter } };
      }
      const [, dashboard] = endpoint.match(/^\/v2\/dashboards\/([^/]+)$/) ?? [];
      if (method === "PUT" && dashboard) {
        if (!(dashboard in widgets)) return { ok: false, errors: [{ message: "Dashboard not found" }] };
        const sent = (params as { widgets?: { widgetable_token: string }[] }).widgets;
        if (sent) widgets[dashboard] = sent.map((widget) => widget.widgetable_token);
        return { ok: true, data: { token: dashboard, widgets: sent } };
      }
      // Also answer /v2/me, /v2/costs and the dashboard reads: every loaded tool needs a response.
      return undefined;
    },
    state: () => ({
      created_reports: reports.map(({ token, filter }) => ({ token, services: servicesIn(filter) })),
      // Sorted, because the order of widgets does not matter here.
      widgets: Object.fromEntries(Object.entries(widgets).map(([token, reports]) => [token, [...reports].sort()])),
    }),
  };
}
```

- `respond` answers requests. Return an API error for something the real API would reject, and `undefined` for something the mock does not cover. `undefined` or a thrown error fails the cell. Do not quietly ignore a parameter you do not model: the model would be judged on a wrong answer.
- **Cover every reasonable request** from the loaded tools. Extend the account instead of narrowing the prompt.
- `state` returns what checks need. Describe meaning rather than raw input, such as which services a filter covers, so equivalent VQL passes. Anything it cannot read must fail the check, not look right.
- Copy how the API behaves, including what it drops or resets. Check Core or the API docs rather than guessing.
- Keep facts the API does not return out of the responses.
- Account responses are not type-checked. Compare them with the Vantage client's types.

## Unit test

Test the case in `test/evals/` with a scripted model: one run that should pass, and one for each trap that should fail. This costs nothing and catches a check that can never fail.

```ts
import assertWorkflow from "../../evals/_lib/assertWorkflow";
import { runToolSelection } from "../../evals/_lib/runToolSelection";
import { scriptedModel } from "./scriptedModel";

const [test] = generateTests();
const output = await runToolSelection({
  prompt: String(test.vars?.prompt),
  // One call per turn, then the answer.
  model: scriptedModel(
    [
      ["query-costs", { /* args */ }],
      ["create-cost-report", { /* args */ }],
      ["update-dashboard", { /* args, with every existing widget and the new report */ }],
    ],
    "EC2 cost the most, so I added a report for it."
  ),
  toolNames: test.vars?.toolNames as string[],
  account: createDashboardsAccount(),
  maxSteps: test.vars?.maxSteps as number,
});
expect(assertWorkflow(output, { vars: test.vars }).pass).toBe(true);
```

[workflowCases.test.ts](../../../../test/evals/workflowCases.test.ts) has a complete, small example.

## Testing a skill

Set `skill` to the folder name in `src/skills/`. Its `SKILL.md` frontmatter needs a one-line `description:` and `tools: [tool-a, tool-b]`. Those tools are loaded too, and every prompt runs twice:

- **with-skill** adds a `load-skill` tool that lists the skill and returns its `SKILL.md`. The model must load it in an earlier turn than its first Vantage call, unless the scenario sets `skillOptional`.
- **without-skill** is the baseline. Its failures are expected and are not regressions. Do not change a tool or prompt to make it pass.

Add `skillOnly: true` to `answer` checks for house style, such as console links, so they are not held against the baseline. Each scenario also needs a check that is not `skillOnly`.

Compare the two runs on the checks they share. If the only failure is a `skillOnly` check or loading the skill, the table does not apply.

| With skill | Without | Meaning |
| --- | --- | --- |
| Pass | Fail | The skill helps |
| Pass | Pass | The skill adds nothing here; consider cutting that part |
| Fail | Pass | The skill may be misleading the model. Repeat the run, then fix the skill |
| Fail | Fail | Either the skill does not cover this, or the eval is wrong |

`load-skill` stands in for the host's own loader, so check in a real MCP host that the skill loads.

## When it fails

| Failure | Look at first |
| --- | --- |
| "modeled by the mock account" | The mock. Extend it if the request was reasonable |
| `state` | The write call's arguments, then the description of the tool that made it |
| `steps` | Whether the route was actually wrong. If not, loosen the step |
| `answer` | Whether the text is wrong or the regex is too strict |
| "finishes with an answer" | `maxSteps`, then repeated calls. The run was cut off or ended without text |
| Skill not loaded | The skill's frontmatter `description` |

One run is one sample. Repeat a surprising result before acting on it.

## Checklist

- [ ] Someone confirmed the intended outcome.
- [ ] A workflow that writes checks `state`, including what must not change.
- [ ] `steps` lists only order that matters, with every tool that could do each step.
- [ ] Each scenario has a trap, and a unit test shows it failing.
- [ ] The mock covers every reasonable request from the loaded tools.
