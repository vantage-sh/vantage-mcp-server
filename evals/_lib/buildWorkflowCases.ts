import type { TestCase } from "promptfoo";
import type { WorkflowExpectation } from "./assertWorkflow";
import { isPositiveCheck } from "./checks";
import { readSkill } from "./skills";

export type WorkflowScenario = WorkflowExpectation & {
  /** Short label for what the prompt exercises, stored as `metadata.scenario`. */
  scenario: string;
  input: string;
};

export type WorkflowEvalDefinition = {
  /** Matches the case file name, so `--tool <workflow>` selects it. */
  workflow: string;
  /** Name of the mock account in `evals/mocks/index.ts` that answers API requests. */
  account: string;
  /** Vantage tools to load, including tempting wrong turns. A skill's own tools are added to these. */
  tools: readonly string[];
  /** Skill in `src/skills/` to test. Runs every prompt with and without it. */
  skill?: string;
  maxSteps: number;
  scenarios: WorkflowScenario[];
};

/**
 * Cases that run a multi-step task against a mock account. With a skill, each prompt also runs
 * without it: that baseline shows what the model already gets right, and so what the skill adds.
 */
export function buildWorkflowCases(definition: WorkflowEvalDefinition): TestCase[] {
  const { workflow, account, maxSteps, skill } = definition;
  // The Vantage tools stay the same with and without the skill, so only the skill differs.
  const toolNames = [...new Set([...(skill ? readSkill(skill).tools : []), ...definition.tools])];
  const runs: { phrasing: string; skill?: string }[] = skill
    ? [{ phrasing: "with-skill", skill }, { phrasing: "without-skill" }]
    : [{ phrasing: "workflow" }];

  return definition.scenarios.flatMap(({ scenario, input, ...expect }) => {
    // Otherwise a run that does nothing could pass: negative checks pass on missing state, and
    // skillOnly checks are dropped from the baseline.
    const hasPositiveCheck =
      expect.steps?.length || expect.state?.some(isPositiveCheck) || expect.answer?.some((check) => !check.skillOnly);
    if (!hasPositiveCheck) {
      throw new Error(
        `${workflow} · ${scenario} needs at least one step, positive state check, or answer check that is not skillOnly.`
      );
    }
    if (expect.steps?.some((step) => step.tools.length === 0)) {
      throw new Error(`${workflow} · ${scenario} has a step with no tools.`);
    }
    const checkedTools = [...(expect.steps ?? []).flatMap((step) => step.tools), ...(expect.forbiddenTools ?? [])];
    const notLoaded = checkedTools.filter((name) => !toolNames.includes(name));
    if (notLoaded.length > 0) {
      throw new Error(`${workflow} · ${scenario} checks tools that are not in \`tools\`: ${notLoaded.join(", ")}.`);
    }
    return runs.map(({ phrasing, skill: offered }) => ({
      description: `${workflow} · ${phrasing} · ${scenario}`,
      vars: { prompt: input, toolNames, account, maxSteps, ...(offered ? { skill: offered } : {}), expect },
      options: { disableVarExpansion: true },
      metadata: { tool: workflow, resource: "workflows", phrasing, scenario },
      assert: [{ type: "javascript" as const, value: "file://_lib/assertWorkflow.ts" }],
    }));
  });
}
