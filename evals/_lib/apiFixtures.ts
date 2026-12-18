import type { Path, ResponseBodyForPathAndMethod, SupportedMethods } from "@vantage-sh/vantage-client";
import type { ToolCallContext } from "../../src/tools/structure/registerTool";
import { type CallCheck, failedChecks } from "./checks";
import type { MockAccount } from "./mockAccount";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

type FixtureResult<P extends Path, M extends SupportedMethods<P>> =
  | { ok: true; data: ResponseBodyForPathAndMethod<P, M> }
  | { ok: false; errors: JsonValue[] };

/**
 * A canned Vantage API response. Fixtures match the request a tool handler sends,
 * after the handler has transformed the model's arguments.
 */
export type ApiFixture = {
  [P in Path]: {
    [M in SupportedMethods<P>]: {
      endpoint: P;
      method: M;
      /** Serves only this tool's requests. Omit to serve any tool that calls the endpoint. */
      tool?: string;
      /** Subset of the request params. Omit to match every request to this endpoint and method. */
      params?: { [key: string]: JsonValue };
      /** Matches only when every check passes against the calling tool's input and this request. */
      when?: readonly CallCheck[];
      result: FixtureResult<P, M>;
    };
  }[SupportedMethods<P>];
}[Path];

export type ApiRequestRecord = {
  endpoint: string;
  method: string;
  params: JsonValue;
  matched: boolean;
};

export function isSubset(expected: JsonValue, actual: unknown): boolean {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((item, index) => isSubset(item, actual[index]))
    );
  }
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual)) {
      return false;
    }
    const record = actual as Record<string, unknown>;
    return Object.entries(expected).every(([key, value]) => key in record && isSubset(value, record[key]));
  }
  return Object.is(expected, actual);
}

function toJson(value: unknown): JsonValue {
  return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as JsonValue);
}

/**
 * Serves the first fixture matching tool, endpoint, method, params, and `when` checks, and records
 * every request. Requests that no fixture matches go to `account`, if there is one. A request
 * nothing answers, or that makes the account throw, is recorded as unmatched and returns an API
 * error, so the handler fails the way a rejected request would.
 */
export function createFixtureApi(
  fixtures: readonly ApiFixture[],
  requests: ApiRequestRecord[],
  call: { toolName: string; input: unknown },
  account?: MockAccount
): ToolCallContext["callVantageApi"] {
  // Fixtures are looked up by value, so the per-endpoint types only matter to callers.
  const callVantageApi = async (endpoint: string, params: unknown, method: string) => {
    const sent = toJson(params);
    const fixture = fixtures.find(
      (candidate) =>
        candidate.endpoint === endpoint &&
        candidate.method === method &&
        (candidate.tool === undefined || candidate.tool === call.toolName) &&
        (candidate.params === undefined || isSubset(candidate.params, sent)) &&
        (candidate.when === undefined || failedChecks(candidate.when, { input: call.input, params: sent }).length === 0)
    );
    const respond = () => fixture?.result ?? account?.respond({ endpoint, method, params: structuredClone(sent) });
    let result: ReturnType<typeof respond>;
    let thrown = "";
    try {
      // Copied, so a later write to the account cannot change what the model has already read.
      result = structuredClone(respond());
    } catch (error) {
      thrown = `: ${error instanceof Error ? error.message : String(error)}`;
    }
    requests.push({ endpoint, method, params: sent, matched: result !== undefined });

    return (
      result ?? {
        ok: false,
        errors: [{ message: `No eval fixture matches ${method} ${endpoint} ${JSON.stringify(sent)}${thrown}` }],
      }
    );
  };
  return callVantageApi as ToolCallContext["callVantageApi"];
}
