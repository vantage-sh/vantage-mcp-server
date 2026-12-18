import { parseToolSelectionOutput, type ToolCallRecord, type ToolCallScore } from "./assertToolCalls";
import { type CallCheck, describeCheck, failedChecks } from "./checks";

export type ScenarioExpectation = {
  toolName: string;
  checks: CallCheck[];
};

function summarize(call: ToolCallRecord): string {
  return `${call.toolName}(${JSON.stringify(call.input ?? {})})`;
}

function failuresFor(call: ToolCallRecord, checks: readonly CallCheck[]): CallCheck[] {
  return failedChecks(checks, { input: call.input, params: call.requests?.[0]?.params });
}

/** A call that passes its checks can still fail: rejected input, an API error, or a missing fixture. */
function callFailed(call: ToolCallRecord): boolean {
  return call.error !== undefined || (call.requests ?? []).some((request) => !request.matched);
}

/**
 * Passes only when the model's first call to the expected tool succeeds and passes every check, and every
 * API request in the run matched a fixture. Later attempts are reported but never pass the cell.
 */
export function scoreScenario(
  calls: ToolCallRecord[],
  expectation: ScenarioExpectation,
  modelText = ""
): ToolCallScore {
  const path = calls.map((call) => call.toolName).join(" → ") || "(no tools)";
  const unmatched = calls.flatMap((call) => (call.requests ?? []).filter((request) => !request.matched));
  const fixtureGap =
    unmatched.length > 0
      ? ` No fixture matched: ${unmatched.map((request) => `${request.method} ${request.endpoint} ${JSON.stringify(request.params)}`).join("; ")}.`
      : "";

  const attempts = calls.filter((call) => call.toolName === expectation.toolName);
  const [first, ...others] = attempts;
  if (!first) {
    const textSummary = modelText.length > 0 ? ` Model response: ${JSON.stringify(modelText)}.` : "";
    return {
      pass: false,
      score: 0,
      reason: `Never called ${expectation.toolName}. Observed: ${path}.${fixtureGap}${textSummary}`,
    };
  }

  // A call made in the same turn as the first had not seen its result, so it is not a retry.
  const retries = others.filter((call) => call.turn === undefined || call.turn !== first.turn);
  const failed = failuresFor(first, expectation.checks);
  const runFailed = callFailed(first) || unmatched.length > 0;
  const pass = failed.length === 0 && !runFailed;
  // A failed call or fixture gap counts as one more failed check, so only a passing cell scores 1.
  const total = expectation.checks.length + (runFailed ? 1 : 0);
  const request = first.requests?.[0]?.params;
  const requestSummary = request === undefined ? "" : ` Request: ${JSON.stringify(request)}.`;
  const errorSummary = first.error ? ` Error: ${first.error}.` : "";
  const failedSummary = failed.length > 0 ? ` Failed: ${failed.map(describeCheck).join("; ")}.` : "";
  let retrySummary = "";
  if ((failed.length > 0 || callFailed(first)) && retries.length > 0) {
    const fixed = retries.find((call) => !callFailed(call) && failuresFor(call, expectation.checks).length === 0);
    retrySummary =
      fixed === undefined
        ? ` Not fixed in ${retries.length} retr${retries.length === 1 ? "y" : "ies"}.`
        : ` Fixed on attempt ${attempts.indexOf(fixed) + 1}: ${summarize(fixed)}.`;
  }

  return {
    pass,
    score: total === 0 ? 1 : (expectation.checks.length - failed.length) / total,
    reason: `${pass ? "First attempt passed" : "First attempt failed"}: ${summarize(first)}. Observed: ${path}.${requestSummary}${errorSummary}${failedSummary}${retrySummary}${fixtureGap}`,
  };
}

export default function assertScenario(output: unknown, context: { vars?: Record<string, unknown> }): ToolCallScore {
  const expectation = context.vars?.expect as ScenarioExpectation | undefined;
  if (!expectation || typeof expectation.toolName !== "string" || !Array.isArray(expectation.checks)) {
    return { pass: false, score: 0, reason: "Test vars.expect must name a tool and list its checks." };
  }

  const actual = parseToolSelectionOutput(output);
  return scoreScenario(actual.toolCalls, expectation, actual.text);
}
