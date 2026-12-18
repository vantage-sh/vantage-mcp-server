import { generateText, type LanguageModel, type StopCondition, stepCountIs, type ToolSet } from "ai";
import type { ApiFixture } from "./apiFixtures";
import type { ToolCallRecord, ToolSelectionOutput } from "./assertToolCalls";
import { buildAiSdkTools, type FixtureExecution } from "./buildAiSdkTools";
import type { MockAccount } from "./mockAccount";
import type { ProviderCallOptions } from "./models";
import { type EvalSkill, LOAD_SKILL_TOOL, loadSkillTool } from "./skills";

export const DEFAULT_FIXTURE_MAX_STEPS = 6;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : JSON.stringify(error);
}

/** The SDK compares step counts for equality, so 0 or 2.5 would never stop a run. */
function requireWholeLimit(name: string, limit: number | undefined): void {
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) {
    throw new Error(`${name} must be a positive whole number. Received: ${limit}.`);
  }
}

/** Stops after the step in which the model reaches `count` calls to `target`. */
function targetCallCountIs(target: string, count: number): StopCondition<ToolSet> {
  return ({ steps }) =>
    steps.flatMap((step) => step.toolCalls).filter((call) => call.toolName === target).length >= count;
}

/**
 * Without fixtures, the model gets one step. With fixtures, handlers run against canned
 * API responses and the model keeps going, including retries after a bad response,
 * until it stops calling tools, reaches `maxSteps`, or makes `maxTargetCalls` calls to `target`.
 */
export async function runToolSelection(opts: {
  prompt: string;
  model: LanguageModel;
  toolNames: readonly string[];
  providerOptions?: ProviderCallOptions;
  fixtures?: readonly ApiFixture[];
  maxSteps?: number;
  target?: string;
  maxTargetCalls?: number;
  /** Answers API requests from synthetic data, like `fixtures`, and runs the tool handlers. */
  account?: MockAccount;
  /** Offers this skill to the model through a stand-in for the host's skill loader. */
  skill?: EvalSkill;
}): Promise<ToolSelectionOutput> {
  requireWholeLimit("maxSteps", opts.maxSteps);
  requireWholeLimit("maxTargetCalls", opts.maxTargetCalls);
  const fixtureExecution: FixtureExecution | undefined =
    opts.fixtures || opts.account
      ? { fixtures: opts.fixtures ?? [], account: opts.account, executions: new Map() }
      : undefined;
  const tools: ToolSet = {
    ...(opts.skill ? { [LOAD_SKILL_TOOL]: loadSkillTool(opts.skill) } : {}),
    ...buildAiSdkTools(opts.toolNames, fixtureExecution),
  };
  const stopWhen = fixtureExecution
    ? [
        stepCountIs(opts.maxSteps ?? DEFAULT_FIXTURE_MAX_STEPS),
        ...(opts.target && opts.maxTargetCalls ? [targetCallCountIs(opts.target, opts.maxTargetCalls)] : []),
      ]
    : stepCountIs(1);

  const result = await generateText({
    model: opts.model,
    tools,
    prompt: opts.prompt,
    providerOptions: opts.providerOptions,
    stopWhen,
  });

  const toolCalls = result.steps
    .flatMap((step, turn) => step.toolCalls.map((call) => ({ call, turn })))
    .map(({ call, turn }): ToolCallRecord => {
      const record: ToolCallRecord = {
        toolName: call.toolName,
        input: call.input,
        ...(fixtureExecution ? { turn } : {}),
      };
      const log = fixtureExecution?.executions.get(call.toolCallId);
      if (log) {
        record.requests = log.requests;
        if (log.error) {
          record.error = log.error;
        }
      }
      if (call.dynamic && call.invalid) {
        record.error = errorMessage(call.error);
      }
      return record;
    });

  const output: ToolSelectionOutput = { toolCalls, text: result.text };
  if (opts.account) {
    output.finishReason = result.finishReason;
    try {
      output.state = opts.account.state?.();
    } catch (error) {
      // Scored as a failure, so the calls that were paid for are still stored.
      output.stateError = errorMessage(error);
    }
  }
  return output;
}
