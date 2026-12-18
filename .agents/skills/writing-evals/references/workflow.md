# Workflow evals

**Question:** given some words, does the model complete a task that takes several tool calls? If a skill guides the task, does it help?

Tools run their real handlers against a **mock account**: a small synthetic Vantage account that answers requests and, if needed, remembers writes. The model runs until it stops calling tools or reaches `maxSteps`.

## Template

No workflow case exists yet, so the first one also adds its mock account.

```ts
import { buildWorkflowCases } from "../../_lib/buildWorkflowCases";

export default function generateTests() {
  return buildWorkflowCases({
    workflow: "report-to-dashboard", // same as the file name
    account: "dashboards", // key in evals/mocks/index.ts
    tools: ["query-costs", "create-cost-report", "update-dashboard" /* lookups and wrong turns */],
    maxSteps: 14,
    scenarios: [
      {
        scenario: "spelled-out",
        input: "Find the AWS service we spent the most on, create a Cost Report for it, and add it to our Engineering Overview dashboard.",
        steps: [{ tools: ["query-costs", "list-costs"] }, { tools: ["create-cost-report"] }, { tools: ["update-dashboard"] }],
        state: [{ label: "has one new report", path: "created_reports.length", equals: 1 }],
        answer: [{ label: "names EC2", matches: "EC2" }],
        forbiddenTools: ["create-dashboard"],
      },
    ],
  });
}
```

## Choosing checks

Judge the outcome first. Add route checks only where the route matters.

| Check | Use it for |
| --- | --- |
| `state` | What the account holds afterwards. **Use it for every workflow that writes.** |
| `answer` | What the user is told, as a regex on the final text. The main check for workflows that only read. |
| `steps` | Calls that must succeed in this order. Extra calls are fine. List every tool that could do the step. |
| `forbiddenTools` | Calls that must never happen, such as a write during an investigation. |

- **The right steps can still do damage.** `update-dashboard` replaces the whole widget list, so a run can make every call in order and delete the other widgets. Check what must survive as well as what must be added.
- **Require order only when a step depends on an earlier one.** Otherwise the eval tests whether the model copies your route.
- **Check passed-along values through `state`.** Mock tokens are predictable, so checking that the dashboard shows `NEW_REPORT` proves the new token was used.
- **Pick answers that need the work**, such as a date or account ID. Accept every reasonable way to write them.

## Prompts and traps

- Write one prompt that spells out the steps and one that gives only the goal. Both should meet the same checks. If only the goal fails, the model can do the steps but does not know they are needed.
- Give each scenario a trap: a plausible shortcut that ends somewhere else. For the template above, make the biggest AWS service over 30 days differ from the biggest one this week, and give another dashboard nearly the same name.
- State today's date. The model has no other way to know it.

## Mock accounts

Add one at `evals/mocks/<name>/account.ts` and list it in `evals/mocks/index.ts`. `evals/_lib/costTable.ts` answers `/v2/costs` from rows.

- `respond` answers requests. Return an API error for something the real API would reject, and `undefined` for something the mock does not cover; `undefined` fails the cell.
- **Cover every reasonable request** from the loaded tools. Extend the account instead of narrowing the prompt.
- `state` returns what checks need. Describe meaning rather than raw input, such as which services a filter covers, so equivalent VQL passes.
- An account that accepts writes must be created fresh for each run. Copy how the API behaves, including what it drops or resets. Check Core or the API docs rather than guessing.
- Keep facts the API does not return out of the responses.

Unit-test the case in `test/evals/` with `scriptedModel`: one run that should pass, and one for each trap that should fail. This costs nothing and catches a check that can never fail.

## Testing a skill

Set `skill` to the folder name in `src/skills/`. Its tools are loaded too, and every prompt runs twice:

- **with-skill** adds a `load-skill` tool that lists the skill and returns its `SKILL.md`. The model must load it before calling Vantage, unless the scenario sets `skillOptional`.
- **without-skill** is the baseline. Its failures are expected and are not regressions. Do not change a tool or prompt to make it pass.

Mark house style, such as console links, as `skillOnly` so it is not held against the baseline.

| With skill | Without | Meaning |
| --- | --- | --- |
| Pass | Fail | The skill helps |
| Pass | Pass | The skill adds nothing here; consider cutting that part |
| Fail | Pass | The skill is misleading the model; fix it first |
| Fail | Fail | Either the skill does not cover this, or the eval is wrong |

`load-skill` stands in for the host's own loader, so check in a real MCP host that the skill loads.

## When it fails

| Failure | Look at first |
| --- | --- |
| "modeled by the mock account" | The mock. Extend it if the request was reasonable |
| `state` | The write call's arguments, then the description of the tool that made it |
| `steps` | Whether the route was actually wrong. If not, loosen the step |
| `answer` | Whether the text is wrong or the regex is too strict |
| "ended without an answer" | `maxSteps`, then repeated calls |
| Skill not loaded | The skill's frontmatter `description` |

One run is one sample. Repeat a surprising result before acting on it.

## Checklist

- [ ] Someone confirmed the intended outcome.
- [ ] A workflow that writes checks `state`, including what must not change.
- [ ] `steps` lists only order that matters, with every tool that could do each step.
- [ ] Each scenario has a trap, and a unit test shows it failing.
- [ ] The mock covers every reasonable request from the loaded tools.
