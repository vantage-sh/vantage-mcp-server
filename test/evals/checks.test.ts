import { describe, expect, it } from "vitest";
import { passesCheck } from "../../evals/_lib/checks";

describe("passesCheck", () => {
  it("passes negative checks on a missing value", () => {
    expect(passesCheck({ notMatches: "aws" }, undefined)).toBe(true);
    expect(passesCheck({ excludes: "aws" }, undefined)).toBe(true);
  });

  it("fails negative checks on a type they cannot read", () => {
    expect(passesCheck({ notMatches: "cost_category" }, ["cost_category"])).toBe(false);
    expect(passesCheck({ notMatches: "cost_category" }, ["service"])).toBe(false);
    expect(passesCheck({ excludes: "aws" }, { provider: "aws" })).toBe(false);
  });

  it("reads strings as text for regexes and as lists for includes and excludes", () => {
    expect(passesCheck({ notMatches: "cost_category" }, "costs.category = 'Storage'")).toBe(true);
    expect(passesCheck({ notMatches: "cost_category" }, "costs.cost_category = 'Storage'")).toBe(false);
    expect(passesCheck({ includes: "region" }, "service, region")).toBe(true);
    expect(passesCheck({ excludes: "category" }, ["cost_category"])).toBe(true);
    expect(passesCheck({ excludes: "category" }, "service,category")).toBe(false);
  });
});
