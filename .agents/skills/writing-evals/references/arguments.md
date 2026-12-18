# Arguments evals

**Question:** once the model reaches for this tool, does it fill in the arguments correctly?

Use these when a tool is easy to call wrongly: VQL filters, groupings, provider slugs, date ranges. Write one or two prompts for each mistake you have evidence of. The code calls these **scenario cases** (`buildScenarioCases`).

Tools run their real handlers, and `callVantageApi` is answered by fixtures. The model may call lookup tools first. The cell passes only if the **first** call to the target succeeds and passes every check.

## Template

No case uses this builder yet, so write the fixtures it imports too.

```ts
import { buildScenarioCases } from "../../_lib/buildCases";
import { awsCostsByCategory, emptyCosts, me } from "../../mocks/costs/fixtures";

export default function generateTests() {
  // Spread this beside buildToolCases(...) if the file also has selection cases.
  return buildScenarioCases({
    target: "query-costs",
    resource: "costs",
    incorrect: emptyCosts,
    fixtures: [me],
    scenarios: [
      {
        scenario: "category-grouping",
        input: "Break down last month's AWS costs in workspace wrkspc_abc123 by cost category and subcategory.",
        checks: [
          { param: "groupings", includes: "cost_category" },
          { param: "groupings", includes: "cost_subcategory" },
        ],
        correct: awsCostsByCategory,
      },
    ],
  });
}
```

## Checks

- `arg` reads the tool input after zod parsing. `param` reads the first API request the handler sent. Prefer `param` when the handler normalizes the value, so a handler fix shows up in the score.
- Each takes one of `equals`, `matches` / `notMatches` (regex source), or `includes` / `excludes` (array members, or comma-separated values in a string).
- Give every scenario at least one positive check. A `notMatches` alone passes when the argument is missing.
- Check what makes the call right, not one spelling of it. VQL can say the same thing several ways.

## Fixtures

- **`correct`** answers the target's call when every check passes. Make it fit the prompt, so an OpenAI prompt gets `open_ai` rows.
- **`incorrect`** answers the target otherwise. Return what production would, such as an empty result or an API error.
- **`fixtures`** answer everything else. Every lookup the model may make needs one; a request nothing matches fails the cell. Another tool on the target's endpoint needs its own.
- The first match wins: `correct`, the scenario's `fixtures`, `incorrect`, then the definition's `fixtures`. Put the API error for one known mistake in the scenario's `fixtures`.
- Share them from `evals/mocks/<resource>/`, typed against the Vantage client's response bodies.

The run stops after `maxTargetCalls` calls to the target (default 1) or `maxSteps` steps (default 6). Raise `maxTargetCalls` to see whether the model recovers from its mistake. The first call still decides the result, and the reason says whether a retry fixed it.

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
- [ ] Each has a positive check and a `correct` response that fits the prompt.
- [ ] Every lookup the model may make has a fixture.
