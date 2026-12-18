---
name: writing-evals
description: Write and iterate on opt-in tool-selection evals for the Vantage MCP server — promptfoo setup, prompt matrix, distractors, failure diagnosis, and JSON/Pages workflow. Use after the user chooses to include evals, or when working on an eval they explicitly requested.
---

# Writing evals

Unit tests prove a tool wires up and the API call shape is right. **Evals prove the description + zod schema are good enough that a model can find and call the tool from a natural-language prompt.** Selection cases stop there. [Scenario cases](#scenario-cases) also run the tool's real handler against canned API responses, to check that the model writes correct arguments (VQL filters, groupings) and that the handler turns them into a correct request. Tool authoring conventions (description style, zod `.describe()` strings) live in `.agents/skills/writing-mcp-tools/SKILL.md`; this skill covers the eval harness and how to iterate when rows fail.

## Opt-in and execution approval

Evals are not a default part of adding or changing a tool. If the user has not already explicitly requested evals, ask whether they want them included. If they opt in, also ask whether the provider API key for the model they intend to use is configured in the ignored `.env` file. If they decline, do not add or modify eval case files, result JSON, or the generated site.

Opting in to eval authoring does **not** authorize running an eval. Model-backed evals make fresh API calls, may incur cost, and can create or replace result JSON. Unless the user explicitly asks to execute the eval:

- Write or update only the case file under `evals/cases/`.
- Do not run `npm run eval`, `npm run eval:all`, or a filtered rerun.
- Do not create or modify files under `evals/results/` or regenerate the eval site as a consequence of the authoring task.
- At handoff, provide the exact targeted command the user can run and mention `npm run eval -- --list-models` for the approved model catalog. You may also offer to run it, but wait for an explicit follow-up.

If the user wants evals but says the required key is not configured, author the case file only and explain the missing setup at handoff. If the user asks to run an eval but has not confirmed credential setup, ask whether the required provider key is configured in `.env`. If they have not selected a model, ask which approved model and effort they want before executing it. Explain that promptfoo loads credentials from `.env` and that every invocation makes fresh, uncached model calls. A repository requirement to produce a baseline before a PR is a pending verification step to report, not authorization to spend API credits.

## Stack and commands

[promptfoo](https://www.promptfoo.dev) + Vercel AI SDK v6 + `@ai-sdk/anthropic` + `@ai-sdk/openai`. The custom provider loads tools from the live `registerTool` registry and asks the model to select one.

| Command                                                                                                                | Purpose                                                         |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `npm run eval -- --tool <name> --model gpt-5.6-sol-high`                                                               | Run one exact tool against one approved model after explicit approval |
| `npm run eval -- --tool <name> --tool <name> --model gpt-5.6-sol-high`                                                 | Run an explicit set of exact tools                              |
| `npm run eval -- --resource <name> --model gpt-5.6-sol-high`                                                           | Run every eval case in one resource directory                   |
| `npm run eval -- --tool <name> --dry-run`                                                                              | Preview the exact resolved scope without model calls            |
| `npm run eval:all -- --model gpt-5.6-sol-high`                                                                         | Deliberately refresh every case against one model               |
| `npm run eval -- --list-models`                                                                                        | Print the approved model × effort catalog                       |
| `npm run eval -- --tool <name> --filter-failing evals/results/<model>/<resource>/<tool>.json --model gpt-5.6-sol-high` | Re-run failures only                                            |
| `npm run eval:site`                                                                                                    | Merge stored JSON → `evals/site/index.html`                     |
| `npm run eval:view`                                                                                                    | promptfoo's local viewer                                        |

`--tool` is an exact selector and may be repeated. `--resource` selects every case under the matching `evals/cases/<resource>/` directory, may be repeated, and accepts an optional trailing slash. The selectors can be combined and are resolved as a deduplicated union before Promptfoo starts. Use `--dry-run` to print that resolved scope without selecting a model or making model calls.

`--model` is required except for `--dry-run`. The slug is an approved model id, optionally plus an effort suffix (`gpt-5.6-sol-high`). Models that do not expose effort (today: `claude-haiku-4-5`) take the bare id. Effort is optional even when the model supports it — `gpt-5.6-sol` uses the provider default. Dotted forms like `gpt-5.6.sol-high` are accepted and stored as `gpt-5.6-sol-high`. The catalog lives in `evals/_lib/models.ts`.

promptfoo loads the ignored `.env` file; set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` there for the selected model's provider before the first run. Do not infer permission to run from the presence of a key. Every eval invocation makes fresh model calls; promptfoo's response cache is disabled. An unfiltered run replaces the selected result JSON. A run using a partial promptfoo filter merges rerun cells into the retained baseline and preserves cells the filter omitted.

Extra promptfoo flags pass through: `--filter-failing <file>`, `--filter-metadata phrasing=direct`.

## Persistence and what to run

JSON under `evals/results/<model>/<resource>/<tool>.json` is the durable store. HTML is disposable.

```
evals/
  cases/<resource>/<tool>.eval.ts             # mirrors src/tools/<resource>/
  results/<model>/<resource>/<tool>.json      # committed per-model slice
  site/                                       # generated report.html → GitHub Pages (not committed)
```

- **Adding a tool:** after the user opts in to evals, write `evals/cases/<resource>/<tool>.eval.ts`. Unless the user explicitly asked for execution and confirmed the required API key is configured, stop there and provide `npm run eval -- --tool <tool> --model <approved-model>` as the next-step command. When explicitly authorized, the run writes `evals/results/<model>/<resource>/<tool>.json` and leaves every other tool's files untouched; then run `npm run eval:site` and commit the new JSON.
- **Editing an existing tool:** update the case file only when the user opts in to eval work. Re-run that tool only when the user explicitly asks and confirms credential setup; its per-tool JSON is replaced.
- **Refreshing one resource:** use `npm run eval -- --resource <resource> --model <approved-model>` only after the user explicitly authorizes the model-backed run. This replaces the per-tool result JSON for every selected case in that resource and leaves other resources untouched.
- **Filtered rerun:** partial filters such as `--filter-failing` and `--filter-metadata` replace matching cells by provider and case identity while preserving every stored cell the filter omitted.
- **Full-model refresh:** the normal `eval` command rejects a missing `--tool` or `--resource` selector. Use `npm run eval:all -- --model <model>` only when you intentionally want to refresh every case for that model.
- **Merge conflicts** on a JSON file: take one side, re-run that tool, commit the result.
- **Browsing results:** `npm run eval:site && open evals/site/index.html`. GitHub Pages at <https://vantage-sh.github.io/vantage-mcp-server/> regenerates HTML from committed JSON on every push to `main` that touches `evals/results/`. No model API keys in CI.

## Layout

```
evals/
  _lib/
    evalArgs.ts           # CLI parsing + targeted/full-run safety guard
    evalScope.ts          # exact tool/resource case discovery and selection
    models.ts             # approved models × effort levels; --model slug parser
    distractors.ts        # registered-tool sampler + optional named distractors
    buildAiSdkTools.ts    # reads from the live registerTool registry → AI SDK tool() defs
    apiFixtures.ts        # ApiFixture type + fixture-backed callVantageApi for scenario cases
    runToolSelection.ts   # { prompt, model, toolNames, fixtures? } → { toolCalls, text }
    provider.ts           # promptfoo custom provider for the selected model
    assertToolCalls.ts    # exact single-call match for selection cases
    checks.ts             # CallCheck predicates shared by fixtures (`when`) and the scenario scorer
    assertScenario.ts     # first-attempt scorer for scenario cases
    buildCases.ts         # buildToolCases (selection) and buildScenarioCases
    run-eval.ts           # CLI: promptfoo eval + split into results/<model>/<resource>/<tool>.json
    generate-site.ts      # merge JSON → evals/site/index.html
  cases/<resource>/<tool>.eval.ts
  mocks/<resource>/       # shared API fixtures for scenario cases
  promptfooconfig.ts
```

OpenAI tools are built with `strict: false`. The Responses API otherwise fills omitted optional args with `""` / placeholders (`x`, `.*`, …), which makes exact arg scoring fail even when tool selection is correct. Do not switch OpenAI evals to Chat Completions solely to avoid that — some models (e.g. `gpt-5.6-luna`) reject function tools on `/v1/chat/completions` unless `reasoning_effort` is `none`.
Case files live under `evals/cases/<resource>/` so they stay out of Vitest's path and match `src/tools/<resource>/`. Use the `.eval.ts` suffix so they are distinct from the tool file and the unit test. `promptfooconfig.ts` picks up every `**/*.eval.ts` file automatically. The adapter imports `src/tools` once and reads tools out of the live `registerTool` registry — adding a new tool to the codebase makes it available to evals automatically; you just need to write its case file.

## The cases

Every tool's case file contains exactly **two selection prompts** — one direct and one inferred/indirect — and each prompt runs against the **one** `--model` you pass with the target plus four distractors loaded. That's two cells total:

| **Direct**   | Can the model call the tool when the user explicitly names its registered identifier while four other tools compete? |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| **Inferred** | Does the description cover the indirect phrasing well enough to beat four competing tools?                             |

To compare models, run the same `--tool` again with a different `--model`; each slug gets its own JSON under `evals/results/<model>/`.

## File template

`evals/cases/current-user/get-myself.eval.ts` is the canonical reference. The shape per tool:

```ts
import { buildToolCases } from "../../_lib/buildCases";

const TARGET = "<tool-name>";

export default function generateTests() {
  return buildToolCases({
    target: TARGET,
    resource: "<resource>",
    // Optional: always include high-signal siblings; remaining slots are sampled.
    distractors: ["<sibling-tool>"],
    directPrompts: [
      { input: "Use <tool-name> to <perform its purpose>.", expected: [{ toolName: TARGET, input: {/* expected args */} }] },
    ],
    inferredPrompts: [
      { input: "<prompt where intent has to be inferred>", expected: [{ toolName: TARGET, input: {/* expected args */} }] },
    ],
  });
}
```

`buildToolCases` tags every case with `metadata.tool` and `metadata.resource` so results land under `evals/results/<model>/<resource>/` and optional Promptfoo metadata filters can narrow an already-resolved scope. The wrapper resolves `--tool` and `--resource` exactly before Promptfoo loads the selected case files.

The selection scorer requires **exactly one** tool call with the expected name and args. Missing calls, extra calls, and multiple expected calls fail the cell. Selection cases do not cover abstention, negative, or multi-tool prompts; [scenario cases](#scenario-cases) allow lookup calls before the target.

## Writing prompts

- **Direct prompts** explicitly include the target's exact registered tool identifier — for example, "Use `get-myself` to inspect the current Vantage credentials." Naming only the concept, title, or resource is not direct enough. These prompts test explicit invocation and argument extraction.
- **Inferred prompts** describe the user's _goal_ without naming the tool — "I want to make sure we don't blow past $50k this quarter" → `create-budget`. They test description coverage and any disambiguating context.
- Every selection prompt expects exactly one tool call. Negative and abstention cases are out of scope.
- Write prompts a Vantage MCP user would _actually_ send. Generic phrasings with no product context (e.g. `"Who am I?"`) put unfair pressure on the description — models may read them as general knowledge questions, not Vantage account queries. Drop or rephrase prompts like that rather than padding the tool description to catch them.
- Use exactly one direct prompt and one inferred prompt per tool. Each additional prompt creates another model call and increases API spend; add scenario prompts only for argument mistakes you have evidence of.

## Scenario cases

Use scenario cases when a tool's arguments are where models fail, not its selection: VQL filters, groupings, provider slugs. They are added alongside the direct and inferred selection prompts, never instead of them. Write one or two prompts per mistake you want to catch, and expect to iterate on the tool until they pass.

Each scenario runs every loaded tool's real handler. `callVantageApi` is replaced by a fixture server: the first `ApiFixture` whose endpoint, method, `params` subset, and `when` checks match the request wins. A scenario's `checks` define a correct target call:

- **Correct** — the target's request gets the scenario's `correct` response: synthetic data that answers the prompt.
- **Wrong** — it gets the `incorrect` response (the definition's default, or the scenario's own), such as an empty result. Give the model a reason to retry, the way production would.
- The run stops after `maxTargetCalls` target calls (default 1) or `maxSteps` steps (default 6), whichever comes first. The cell passes only if the **first** target call succeeds and passes every check.
- Raise `maxTargetCalls` on the definition, or on one scenario, for multi-call flows such as pagination, or to see whether a retry fixes a wrong call (the reason then says). Lookup calls don't count, but keep `maxSteps` high enough to cover them plus the target calls. A step with parallel target calls can go past the limit; the run stops after that step.

```ts
import { buildScenarioCases, buildToolCases } from "../../_lib/buildCases";
import { awsCostsByCategory, emptyCosts, me } from "../../mocks/costs/fixtures";

const TARGET = "query-costs";

export default function generateTests() {
  return [
    ...buildToolCases({ target: TARGET, resource: "costs", directPrompts: [/* ... */], inferredPrompts: [/* ... */] }),
    ...buildScenarioCases({
      target: TARGET,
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
    }),
  ];
}
```

- **Checks** apply to the target call. `arg` reads the tool input after zod parsing, so defaults and transforms are applied; `param` reads the first API request the handler sent. Each check takes one of `equals`, `matches` / `notMatches` (regex source), or `includes` / `excludes` (array members, or comma-separated values in a string).
- **Prefer `param` checks** when the handler normalizes the value, so a handler fix shows up in the score. Use `arg` checks for values the handler passes through unchanged, such as `filter`.
- **Give every scenario at least one positive check.** Checks that only say what must not appear pass when the model omits the argument entirely.
- **Make the `correct` response fit the prompt** (an OpenAI prompt gets `open_ai` rows), so the model can finish once it gets the query right.
- **`correct` and `incorrect` answer only the target.** Another tool on the same endpoint, such as `list-costs` beside `query-costs`, needs its own fixture in `fixtures`. Set `tool` on a fixture to limit it to one tool.
- **Fixture order** is `correct`, then the scenario's `fixtures`, then `incorrect`, then the definition's `fixtures`. Put a production-style API error for one known mistake in the scenario's `fixtures`; give every lookup tool the case allows a fixture in the definition's. Requests without a match return an API error and fail the cell.
- **Shared fixtures** live in `evals/mocks/<resource>/` and are typed against the Vantage client's response bodies; cases import them instead of writing payloads inline.
- **Fixture data is synthetic.** Fixtures and requests are stored in result JSON, which is published to GitHub Pages. Never copy responses from a real account.

## Distractors

`pickTools(target)` returns the target plus four distractors sampled from every other tool in the live registry. The target-derived shuffle is deterministic: the sample is broad without changing between reruns. Adding or removing registered tools can change the sample.

When a tool has close neighbours (for example `list-budgets`, `list-folders`, and `list-cost-reports`), name the high-signal siblings on the eval definition:

```ts
return buildToolCases({
  target: TARGET,
  resource: "budgets",
  distractors: ["list-folders", "list-cost-reports"],
  // prompts...
});
```

- Named distractors are loaded first and the remaining slots are sampled automatically. Provide at most four unique, registered tool names; do not include the target itself.
- `buildToolCases` sets `options.disableVarExpansion: true` so promptfoo does not expand the `distractors` / `expected` arrays into separate test cases.

## Reading failures

The failing prompt tells you _what to fix_:

| Failure pattern                          | Most likely cause                                                                  | Fix                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Direct** fails                         | The prompt does not use the exact registered name, or required arguments are unclear. | Correct the tool identifier in the prompt; tighten zod argument descriptions.                 |
| **Inferred** selects no tool              | The description does not cover the indirect phrasing.                              | Add one sentence connecting the goal to the tool (cap: one sentence).                         |
| A distractor wins                         | The target and a competing tool are not sufficiently distinct.                     | Inspect the loaded distractors and disambiguate the target description or argument schema.    |
| Only the smallest model fails one prompt | Often a prompt-fairness issue, not a description issue.                            | Drop or rephrase the prompt. Don't grow the description to win a single weak-model row.       |
| Wrong args (right tool)                  | A zod field is missing a useful `.describe()`, or a required field looks optional. | Tighten `.describe()` strings; add `.default()` if the value is genuinely defaultable.        |

**Iteration order when an eval fails:**

1. **Zod schema first** — better `.describe()` on the args, tighter constraints (`min(1)`, `enum(...)`), or a `default(...)` where the model shouldn't have to guess.
2. **Tool description second** — add one sentence if needed; do not write paragraphs to win a single failure.
3. **Prompt third** — if the prompt isn't realistic, fix the prompt rather than the description.
4. **Accept the floor** — if only the smallest model fails on a fair prompt after the above, that's a model floor, not a tool bug.

The rule is: **don't write to the eval.** The eval validates the description and schema; making the description longer just to game one row defeats the point. If you're tempted, double-check the prompt is one a user would actually send.

## Checklist

- [ ] The user explicitly opted in to evals; otherwise no files under `evals/` were added or modified.
- [ ] The user was asked whether the provider API key they intend to use is configured in `.env`.
- [ ] `evals/cases/<resource>/<tool>.eval.ts` contains exactly one direct prompt and one inferred prompt.
- [ ] The direct prompt contains the exact registered tool identifier; the inferred prompt does not name the tool.
- [ ] Every selection prompt expects exactly one tool call with exact args.
- [ ] Scenario prompts, if any, each have a positive check and a `correct` response that fits the prompt, and every lookup the model may make has a synthetic fixture.
- [ ] Both prompts are things a Vantage MCP user would actually send.
- [ ] Named distractors documented if the default pool is too weak for sibling tools.
- [ ] If execution was not explicitly requested, no model-backed eval was run and the handoff includes the targeted command plus model-selection instructions.
- [ ] If execution was explicitly requested, the user confirmed credential setup and selected the model and effort before the run.
- [ ] After an authorized run, `npm run eval -- --tool <tool> --model <selected-model>` is green and the new result JSON is staged as the baseline.
- [ ] After an authorized run, `npm run eval:site` has been run locally if you want to inspect the report before push.
