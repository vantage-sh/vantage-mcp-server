# Selection evals

**Question:** given a prompt, does the model pick this tool over its neighbors?

Tools do nothing when called. The model gets one step with the target and four distractors, and passes if it makes **exactly one** call, to the target, with exactly the expected arguments.

## Template

`evals/cases/current-user/get-myself.eval.ts` is the reference.

```ts
import { buildToolCases } from "../../_lib/buildCases";

const TARGET = "<tool-name>";

export default function generateTests() {
  return buildToolCases({
    target: TARGET,
    resource: "<resource>",
    distractors: ["<sibling-tool>"], // optional
    directPrompts: [
      { input: "Use <tool-name> to <do its job>.", expected: [{ toolName: TARGET, input: {/* exact args */} }] },
    ],
    inferredPrompts: [
      { input: "<a goal, without the tool's name>", expected: [{ toolName: TARGET, input: {/* exact args */} }] },
    ],
  });
}
```

## Prompts

Write exactly one of each:

- **Direct** names the registered tool identifier: "Use `get-myself` to inspect the current Vantage credentials." A title or concept is not direct enough. It tests whether the model can call the tool at all.
- **Inferred** gives the goal without the tool name: "What is my default workspace?" → `get-myself`. It tests whether the description covers what users say.

Include every required value in the prompt, because arguments are compared exactly. They are compared after zod parsing, so `expected` must include defaults, such as `page: 1`. If more than one set of arguments would be right, use an [arguments eval](arguments.md). If a lookup has to come first, use an arguments or [workflow](workflow.md) eval.

## Distractors

Four are sampled from the other registered tools. The sample is stable between runs but can change when tools are added or removed. Name up to four siblings in `distractors` when the target has close neighbors, such as `list-budgets` and `list-folders`; sampling fills the rest.

## When it fails

| Failure | Likely cause | Fix |
| --- | --- | --- |
| Direct fails | Wrong identifier in the prompt, or unclear required arguments | Correct the prompt, or the zod `.describe()` text |
| Inferred picks no tool | The description misses how users say it | Add at most one sentence linking the goal to the tool |
| A distractor wins | The two tools read alike | Make their descriptions or schemas distinct |
| Right tool, wrong arguments | A field is unclear or looks optional | Improve `.describe()`, add an enum, or a real default |

Change the zod schema first, then the description, then the prompt.

## Checklist

- [ ] One direct prompt with the registered identifier and one inferred prompt without it.
- [ ] Each expects one call with exact arguments that the prompt determines.
- [ ] Close siblings are named as distractors.
