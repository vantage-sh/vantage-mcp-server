# Arguments evals

**Question:** once the model reaches for this tool, does it fill in the arguments correctly?

Use these when a tool is easy to call wrongly: VQL filters, groupings, provider slugs, date ranges. Write one or two prompts for each mistake you have evidence of. The code calls these **scenario cases** (`buildScenarioCases`).

Tools run their real handlers, and `callVantageApi` is answered by fixtures. The model may call lookup tools first. The cell passes only if the **first** call to the target succeeds and passes every check.

## Template

No case uses this builder yet, so write the fixtures it imports too.

```ts
// evals/cases/costs/query-costs.eval.ts
import { buildScenarioCases } from "../../_lib/buildCases";
import { awsCostsByCategory, costIntegrations, costProviders, costServices, emptyCosts, me } from "../../mocks/costs/fixtures";

export default function generateTests() {
  // If the file also has selection cases: return [...buildToolCases({ ... }), ...buildScenarioCases({ ... })];
  return buildScenarioCases({
    target: "query-costs",
    resource: "costs",
    distractors: ["get-myself", "list-cost-integrations", "list-cost-providers", "list-cost-services"],
    fixtures: [me, costIntegrations, costProviders, costServices], // one for each tool in `distractors`
    incorrect: emptyCosts,
    scenarios: [
      {
        scenario: "category-grouping",
        input:
          "Break down AWS costs in workspace wrkspc_abc123 by cost category and subcategory, from 2026-11-01 to 2026-11-30.",
        checks: [
          { param: "groupings", includes: "cost_category" },
          { param: "groupings", includes: "cost_subcategory" },
          { param: "workspace_token", equals: "wrkspc_abc123" },
          // Only AWS, with or without extra parentheses or spaces.
          { param: "filter", matches: "^\\(*costs\\.provider\\s*=\\s*'aws'\\)*$" },
          { param: "start_date", equals: "2026-11-01" },
          { param: "end_date", equals: "2026-11-30" },
        ],
        correct: awsCostsByCategory,
      },
    ],
  });
}
```

## Tools

The model sees the target and **four other tools**, as in a selection eval. Adding a fixture does not load its tool: name the lookups the model may need in `distractors`, up to four. Any slots you leave empty are filled with sampled tools that have no fixture, so name all four when you can.

## Checks

- `arg` reads the tool input after zod parsing. `param` reads the first API request the handler sent. Prefer `param` when the handler normalizes the value, so a handler fix shows up in the score. Both take a top-level key, and the two can differ: `query-costs` takes `arg: "settings_include_tax"` and sends `param: "settings[include_tax]"`.
- **Anything you do not check is not scored**, even if the prompt asks for it.
- Every scenario needs a positive check: `equals`, `matches` or `includes`. The others also pass when the argument is missing.
- Check what makes the call right, not one spelling of it. VQL can say the same thing several ways.

| Check | Works on |
| --- | --- |
| `equals` | Any value, compared exactly |
| `matches` / `notMatches` | Strings, such as VQL. Regex source, case-sensitive unless you add `flags: "i"` |
| `includes` / `excludes` | One member of an array or of a comma-separated string. Not VQL |

## Fixtures

A fixture matches the request the handler sends, not the tool call:

```ts
// evals/mocks/costs/fixtures.ts
import type { ApiFixture } from "../../_lib/apiFixtures";

export const emptyCosts: ApiFixture = {
  endpoint: "/v2/costs",
  method: "GET",
  result: { ok: true, data: { costs: [], total_cost: { amount: "0.00", currency: "USD" } } },
};

// For a scenario's `fixtures`: the API's answer to one known mistake.
export const rejectedGrouping: ApiFixture = {
  endpoint: "/v2/costs",
  method: "GET",
  tool: "query-costs", // optional: only answer this tool
  params: { groupings: "category" }, // optional: only match requests that contain these values
  result: { ok: false, errors: [{ message: "Invalid grouping: category" }] },
};
```

- **`correct`** answers the target's call when every check passes. Make it fit the prompt, so an OpenAI prompt gets `open_ai` rows.
- **`incorrect`** answers the target otherwise. Return what production would, such as an empty result or an API error. A scenario can set its own.
- **`fixtures`** answer everything else. A request nothing matches fails the cell. Another tool on the target's endpoint needs its own.
- `data` is typed as the API's full response for that endpoint, so `npm run type-check` names any field you leave out.
- The first match wins: `correct`, the scenario's `fixtures`, `incorrect`, then the definition's `fixtures`. The builder limits `correct` and `incorrect` to the target and adds the checks to `correct`.

## Retries

The run stops after `maxTargetCalls` calls to the target (default 1, set on the definition or a scenario) or `maxSteps` steps (default 6, definition only). At the default the model never sees `correct` or `incorrect`, so a small valid response is enough.

Limits apply after each turn, so a model that makes two calls at once can go over. Those are not counted as retries.

Raise `maxTargetCalls` to see whether the model recovers from its mistake. The first call still decides the result, and the reason says whether a retry fixed it.

## Test it for free

Run the case with a scripted model before paying for a real one: one call that should pass, and one for each mistake. Use the [workflow guide's test](workflow.md#unit-test), but pass `fixtures`, `target` and `maxTargetCalls` from `test.vars` instead of `account`, take `toolNames` from `pickTools(target, distractors)`, and score with `assertScenario`. It catches a misspelled `arg` or `param`.

## When it fails

| Failure | Likely cause | Fix |
| --- | --- | --- |
| "No fixture matched" | The eval does not cover a reasonable lookup | Add the fixture |
| Never called the target | The prompt is ambiguous, or selection is the problem | Clarify the prompt, or write a selection eval |
| Wrong value, fixed on retry | The API error teaches what the schema should have | Move that fact into the field's `.describe()` |
| Wrong value, not fixed | The schema or description does not explain the rule | Improve the field, or have the handler normalize it |
| Right call marked wrong | The check accepts one spelling only | Loosen the check |

## Checklist

- [ ] Each scenario comes from a mistake you have evidence of.
- [ ] The checks cover everything in the prompt that makes the call right, and `correct` fits the prompt.
- [ ] Every lookup the model may need is in `distractors` and has a fixture.
