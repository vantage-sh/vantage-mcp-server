import type { JsonValue } from "./apiFixtures";

export type MockRequest = { endpoint: string; method: string; params: JsonValue };
export type MockResponse = { ok: true; data: unknown } | { ok: false; errors: JsonValue[] };

/** A synthetic Vantage account that lives for one eval run, so writes never leak into another run. */
export type MockAccount = {
  /**
   * Answers an API request. Return undefined, or throw, for a request the account does not model:
   * the tool gets an API error and the cell fails, so gaps are visible.
   */
  respond: (request: MockRequest) => MockResponse | undefined;
  /** What the account holds after the run, for `state` checks. Only accounts that accept writes need it. */
  state?: () => JsonValue;
};
