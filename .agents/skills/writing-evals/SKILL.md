---
name: writing-evals
description: Write, run and iterate on opt-in, model-backed evals for the Vantage MCP server. Covers choosing what to test (tool selection, tool arguments, or a multi-step workflow with or without a skill), writing the cases, approval to run them, and reading failures. Use after the user chooses to include evals, or when working on an eval they explicitly requested.
---

# Writing evals

Unit tests prove that a tool works when it is called correctly. Evals show what a model does with the tools when a user asks for something. Start from the question you want answered:

| Question | Kind | Builder | Guide |
| --- | --- | --- | --- |
| Does the model pick this tool? | Selection | `buildToolCases` | [selection.md](references/selection.md) |
| Does it call this tool with the right arguments? | Arguments | `buildScenarioCases` | [arguments.md](references/arguments.md) |
| Does it complete a multi-step task? Does a skill help? | Workflow | `buildWorkflowCases` | [workflow.md](references/workflow.md) |

Read the guide for the kind you chose before writing the case. Each has its template, prompt advice, failure guide and checklist.

- **Pick the narrowest kind that answers the question.** A wrong filter on one tool is an arguments eval, even if users meet it in the middle of a longer task.
- **A new tool gets selection cases.** If you are adding arguments or workflow cases for a known problem, you do not need selection cases too.
- **Use evidence.** A bug report, a failed session, or a common sequence in logs makes a better case than a guess. Logs show what models did, not what was right, so have someone confirm the intended outcome. Rewrite the prompt and data; never copy them.

## Approval

Evals are opt-in. If the user has not asked for them, ask. If they decline, leave everything under `evals/` alone.

**Writing an eval does not authorize running it.** Runs make fresh, uncached model calls that cost money and replace stored results. Run one only when the user has:

1. explicitly asked for the run,
2. chosen the model and effort, written as one slug such as `gpt-5.6-sol-high` (`npm run eval -- --list-models` prints the approved ones), and
3. confirmed that the provider's key (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`) is in the ignored `.env` file. Finding a key there is not permission.

Otherwise write the case, check it with the free commands below, and hand off the exact command to run. Do not touch `evals/results/`.

## Rules for every kind

- **Don't write to the eval.** The eval checks the tool, its description or the skill. Do not add wording to one of those just to win a prompt. If a fix would not help a real user, fix the prompt or accept the failure.
- **Write prompts a Vantage user would send.** "Who am I?" reads as general knowledge. "What is my default workspace?" does not.
- **Pin dates.** The model does not know today's date. Give exact dates, or say what today is before using a phrase like "last 30 days".
- **Synthetic data only.** Prompts, mock data, requests and answers are stored in result JSON and published to GitHub Pages. Never copy from a real account, including from logs.
- **Keep the suite small.** Every prompt is paid for on every run and every model. Add one only if it can fail for a reason the others cannot.
- **A check must be able to fail.** Work out which wrong behavior each check catches. Checks that only say what must not happen also pass when the model does nothing. A check on one argument says nothing about the others.

## Commands

| Command | Model calls | Purpose |
| --- | --- | --- |
| `npm run eval -- --tool <name> --dry-run` | No | Show which case files a selector matches |
| `npm run type-check`, `npm run lint`, `npx vitest run test/evals` | No | Check cases, mocks and scorers, including misspelled tool and account names |
| `npm run eval:site` | No | Build the report from stored results |
| `npm run eval -- --tool <name> --model <slug>` | **Yes** | Run one case file and replace its results |
| `npm run eval -- --resource <name> --model <slug>` | **Yes** | Run every case file in one folder |
| `npm run eval -- --tool <name> --filter-failing <result.json> --model <slug>` | **Yes** | Re-run failures and keep the other cells. **Not after editing the case** (see below) |
| `npm run eval:all -- --model <slug>` | **Yes** | Refresh everything for one model |

`--filter-failing` replays the prompt, checks and fixtures saved in the result JSON. Use it after changing a tool, a skill's instructions or a mock account. If you changed the case file or a skill's `tools:` list, run the whole file, or you pay to run the old case again.

`--tool` is the case file's name without `.eval.ts`, so it also selects workflows. [EVALS.md](../../../EVALS.md) covers model slugs, stored results and the published report.

## Where things go

```
evals/
  cases/<resource>/<tool>.eval.ts        # selection and arguments cases; mirrors src/tools/
  cases/workflows/<workflow>.eval.ts     # workflow cases
  mocks/                                 # synthetic API responses and accounts
  results/<model>/<resource>/<name>.json # committed outcomes; workflows use the resource `workflows`
  _lib/                                  # builders, scorers and runner
```

Case files are discovered by their `.eval.ts` suffix, and tools come from the live `registerTool` registry, so neither needs registering.

## Reading any failure

Read the stored `reason`, then the tool calls, before changing anything. Decide which of these failed:

1. **The eval.** A mock did not cover a reasonable request, a check rejects a right answer, or the prompt is ambiguous. Fix the eval.
2. **The product.** The schema, description, API behavior or skill led the model wrong. Fix that, using the order in the kind's guide.
3. **The model.** Only the smallest model fails a fair prompt. Accept it.

If a failure shows that a tool does not do what it advertises, tell the user; do not bury it in the result JSON.

## Checklist

- [ ] The user opted in to evals.
- [ ] The kind matches the question, and the checklist in its guide is complete.
- [ ] Prompts and mock data are synthetic.
- [ ] Type-check, lint and `test/evals` pass, and `--dry-run` finds the case.
- [ ] If no run was authorized: none was made, and the handoff gives the command and says the case has not been run.
- [ ] If a run was authorized: each failure is fixed or explained, and the new result JSON is staged.
