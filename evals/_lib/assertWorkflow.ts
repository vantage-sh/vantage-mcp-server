import type { JsonValue } from "./apiFixtures";
import { parseToolSelectionOutput, type ToolCallRecord, type ToolCallScore } from "./assertToolCalls";
import { type CallCheck, failedChecks, passesCheck, type ValueCheck } from "./checks";
import { LOAD_SKILL_TOOL } from "./skills";

export type WorkflowStep = {
  /** Tools that can do this step. Any one of them will do. */
  tools: string[];
  /** What the call must look like. Omit when making the call at all is enough. */
  checks?: CallCheck[];
};

export type StateCheck = {
  /** What must be true of the account, in plain words. Shown when the check fails. */
  label: string;
  /** Dot path into the mock account's `state()`, such as `created_reports.length`. */
  path: string;
} & ValueCheck;

export type AnswerCheck = {
  /** What the answer must get right, in plain words. Shown when the check fails. */
  label: string;
  /** Regex source, matched case-insensitively against the final answer. */
  matches: string;
  /** Facts only the skill asks for, such as console links. Not held against the baseline. */
  skillOnly?: boolean;
};

export type WorkflowExpectation = {
  /** What the account must hold afterwards. The best check for a workflow that writes. */
  state?: StateCheck[];
  /** What the model must tell the user. The best check for a workflow that only reads. */
  answer?: AnswerCheck[];
  /**
   * Successful calls that must happen in this order, each in a later turn than the one before so it
   * can use that result. Other calls may come before, between or after.
   */
  steps?: WorkflowStep[];
  forbiddenTools?: string[];
  /** Set when the skill may help with this prompt but the model can skip it. */
  skillOptional?: boolean;
};

export type WorkflowRun = {
  calls: ToolCallRecord[];
  text: string;
  finishReason?: string;
  state?: JsonValue;
  stateError?: string;
  skill?: string;
};

function valueAt(state: JsonValue | undefined, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((value, key) => (value as Record<string, unknown> | null | undefined)?.[key], state);
}

/** Records without a turn are treated as one call per turn. */
function turnOf(call: ToolCallRecord, index: number): number {
  return call.turn ?? index;
}

function succeeded(call: ToolCallRecord): boolean {
  return call.error === undefined && (call.requests ?? []).every((request) => request.matched);
}

/** Counts how many steps, from the first, the calls complete in order and in separate turns. */
function completedSteps(calls: readonly ToolCallRecord[], steps: readonly WorkflowStep[]): number {
  let done = 0;
  let lastTurn = -1;
  for (const [index, call] of calls.entries()) {
    const step = steps[done];
    if (!step) break;
    const turn = turnOf(call, index);
    if (turn <= lastTurn) continue;
    const checks = failedChecks(step.checks ?? [], { input: call.input, params: call.requests?.[0]?.params });
    if (step.tools.includes(call.toolName) && succeeded(call) && checks.length === 0) {
      done += 1;
      lastTurn = turn;
    }
  }
  return done;
}

/** Scores what the run achieved. The route is left open except for `steps` and `forbiddenTools`. */
export function scoreWorkflow(
  { calls, text, finishReason, state, stateError, skill }: WorkflowRun,
  expected: WorkflowExpectation
): ToolCallScore {
  const turnsWhere = (matches: (call: ToolCallRecord) => boolean) =>
    calls.flatMap((call, index) => (matches(call) ? [turnOf(call, index)] : []));
  const loadedAt = Math.min(
    ...turnsWhere(
      (call) => call.toolName === LOAD_SKILL_TOOL && (call.input as { name?: unknown } | undefined)?.name === skill
    )
  );
  const vantageAt = Math.min(...turnsWhere((call) => call.toolName !== LOAD_SKILL_TOOL));
  const answered = finishReason === "stop" && text.trim() !== "";
  const done = completedSteps(calls, expected.steps ?? []);

  const results = [
    ...(skill && !expected.skillOptional
      ? [
          {
            label: "loads the skill before calling Vantage",
            // Math.min of no turns is Infinity. A call in the same turn was made before the skill was read.
            pass: Number.isFinite(loadedAt) && loadedAt < vantageAt,
          },
        ]
      : []),
    ...(expected.steps ?? []).map(({ tools, checks }, index) => ({
      label: `step ${index + 1}: ${tools.join(" or ")}${checks ? ` with ${JSON.stringify(checks)}` : ""}`,
      pass: index < done,
    })),
    ...(expected.forbiddenTools ?? []).map((toolName) => ({
      label: `does not call ${toolName}`,
      pass: !calls.some((call) => call.toolName === toolName),
    })),
    ...(expected.state ?? []).map((check) => ({
      label: `account: ${check.label}`,
      pass: passesCheck(check, valueAt(state, check.path)),
    })),
    ...(expected.answer ?? [])
      .filter((check) => skill || !check.skillOnly)
      .map(({ label, matches }) => ({ label: `answer ${label}`, pass: new RegExp(matches, "i").test(text) })),
    ...(stateError === undefined ? [] : [{ label: `the mock account's state() threw: ${stateError}`, pass: false }]),
    { label: "finishes with an answer", pass: answered },
    {
      label: "every API request is modeled by the mock account",
      pass: calls.every((call) => (call.requests ?? []).every((request) => request.matched)),
    },
  ];

  const failed = results.filter((result) => !result.pass);
  const path = calls.map((call) => call.toolName).join(" → ") || "(no tools)";
  const errors = calls.flatMap((call) => (call.error ? [`${call.toolName}: ${call.error}`] : []));
  return {
    pass: failed.length === 0,
    score: (results.length - failed.length) / results.length,
    reason: [
      failed.length === 0 ? "Passed." : `Failed: ${failed.map((result) => result.label).join("; ")}.`,
      `${calls.length} calls: ${path}.`,
      ...(errors.length > 0 ? [`Tool errors: ${errors.join("; ")}.`] : []),
      ...(answered ? [] : [`The run ended without an answer (finish reason: ${finishReason ?? "unknown"}).`]),
    ].join(" "),
  };
}

export default function assertWorkflow(output: unknown, context: { vars?: Record<string, unknown> }): ToolCallScore {
  const expected = context.vars?.expect as WorkflowExpectation | undefined;
  if (!expected || (!expected.steps?.length && !expected.state?.length && !expected.answer?.length)) {
    return { pass: false, score: 0, reason: "Test vars.expect must list steps, state or answer checks." };
  }
  const { toolCalls, ...run } = parseToolSelectionOutput(output);
  return scoreWorkflow({ calls: toolCalls, ...run, skill: context.vars?.skill as string | undefined }, expected);
}
