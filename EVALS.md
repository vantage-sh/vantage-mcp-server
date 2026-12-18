# Evals

Unit tests prove a tool works when it is called correctly. Evals show what a **model** does with our
tools when a user asks for something.

This page is the approach and the day-to-day workflow. How to write a case lives in
[`.agents/skills/writing-evals/SKILL.md`](.agents/skills/writing-evals/SKILL.md).

## Approach

There are three kinds of eval, one for each question we ask:

| Kind          | Question                                                        | How it runs                                                                                                           |
| ------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Selection** | Does the model pick the right tool?                             | One step, with the target and four distractors. Tools do nothing.                                                     |
| **Arguments** | Does it call that tool correctly?                               | Real handlers, with canned API responses. The first call to the target is scored.                                     |
| **Workflow**  | Does it complete a multi-step task? Does a skill help it do so? | Real handlers, with a synthetic account. What the account holds afterwards, the answer and key steps can be scored. |

We never call the Vantage API. In arguments and workflow cases the tool handlers run, but
`callVantageApi` is answered in-process from synthetic data.

Each new tool has two selection prompts: a **direct** one that names the tool, and an **inferred** one
that gives only a goal ("I need my default workspace token before I query costs"). Arguments and
workflow cases are added where we have seen models go wrong, or where a task matters enough to protect.

A workflow that tests a skill runs each prompt with and without it. The run without it is a baseline,
so failures there are expected: they show what the skill adds.

To compare models, we replay the same cases with a different `--model`. We do not expand the suite into
an always-on grid of every model.

## Why we keep the outcomes

Calling frontier models is slow and expensive. We run a tool against a model **once**, then keep the result.

JSON under `evals/results/<model>/<resource>/<tool>.json` is the durable store. Adding `get-myself`
against `gpt-5.6-sol-high` writes only that file. Every other tool and model stays put. HTML is
generated from those files and is disposable.

That is how we avoid re-running the entire suite: new work is "this tool, this model." Overwriting
is the same command; it replaces that one JSON file.

Eval runs always make fresh model calls. The committed JSON is the retained baseline; promptfoo's local
response cache is disabled so "run this eval" unambiguously means "refresh this result."

## GitHub Pages

CI does **not** call models. On every push to `main` that touches `evals/results/`, GitHub Actions
merges the committed JSON and deploys a static report to Pages:

<https://vantage-sh.github.io/vantage-mcp-server/>

No API keys in CI. If the JSON is in the repo, the report can be rebuilt.

## Layout

```
evals/
  cases/<resource>/<tool>.eval.ts          # selection and arguments cases
  cases/workflows/<workflow>.eval.ts       # multi-step tasks
  mocks/                                   # synthetic API responses and accounts
  results/<model>/<resource>/<tool>.json   # committed outcomes
  site/                                    # generated HTML (not committed)
```

Apart from `workflows`, case folders mirror `src/tools/<resource>/`. Result folders use the `--model` slug, including effort
when you set one (`gpt-5.6-sol-high`).

## View outcomes locally

You need the committed JSON; you do not need model API keys.

```bash
npm run eval:site
open evals/site/index.html
```

`eval:site` merges every file under `evals/results/` into a single table
(tool × phrasing × prompt, with a column per model). Filter by tool in the page header.

`npm run eval:view` opens promptfoo's interactive viewer if you want the raw run UI instead of the static report.

The live report is at <https://vantage-sh.github.io/vantage-mcp-server/>.

## Run a new eval

The [writing-evals skill](.agents/skills/writing-evals/SKILL.md) has a template for each kind.

Set `ANTHROPIC_API_KEY` and/or `OPENAI_API_KEY` in `.env` for the provider you are running. Then:

```bash
npm run eval -- --list-models
npm run eval -- --tool get-myself --model gpt-5.6-sol-high
```

`--model` is required. The slug is an approved model id, optionally plus an effort
suffix (`gpt-5.6-sol-high`). Models that do not expose effort (for example `claude-haiku-4-5`)
take the bare id. Effort is optional even when the model supports it — `gpt-5.6-sol`
uses the provider default.

`--tool` takes the case file's name, so it selects workflows too. The command
above runs only that file's cases and writes:

`evals/results/gpt-5.6-sol-high/current-user/get-myself.json`

Other result files are left alone. Commit the new JSON. Optionally run `npm run eval:site` to
inspect the report before you push. After merge to `main`, Pages picks up the file automatically.

To score the same tool on another model, run the command again with a different `--model`. Each
slug gets its own folder.

## Overwrite an eval

Re-run the same `--tool` and `--model`. The existing JSON for that pair is replaced.

```bash
npm run eval -- --tool get-myself --model gpt-5.6-sol-high
```

Do this when you change the tool's description or Zod schema, a skill the case tests, or the case
file itself. You do not need to re-run every model unless you want those baselines refreshed too.

Useful flags:

- `--resource <folder>` — run every case file in one folder, such as `workflows`.
- `--dry-run` — print the selected case files without calling a model.
- `--filter-failing evals/results/<model>/<resource>/<tool>.json` — re-run only the failing cells from a previous file. Still pass `--tool` and `--model`. This replays the prompt, checks and fixtures saved in that file, so after editing the case itself, run the whole file instead.

The normal `eval` command requires `--tool` or `--resource` and rejects an implicit full-suite run. To deliberately
refresh every case for a model—for example, when establishing a baseline for a newly approved model—run:

```bash
npm run eval:all -- --model gpt-5.6-sol-high
```
