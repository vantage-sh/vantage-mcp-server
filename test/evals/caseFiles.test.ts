import { join } from "node:path";
import type { TestCase } from "promptfoo";
import { describe, expect, it } from "vitest";
import { pickTools } from "../../evals/_lib/distractors";
import { discoverEvalCases } from "../../evals/_lib/evalScope";
import { MOCK_ACCOUNTS } from "../../evals/mocks";
import { getRegisteredToolNames } from "../../src/tools/structure/registerTool";

const registered = new Set(getRegisteredToolNames());
const evalsDir = join(process.cwd(), "evals");

/** Loads every case file the way a paid run would, so a misspelled name fails here for free. */
describe.each(discoverEvalCases(join(evalsDir, "cases")))("$resource/$tool", ({ path, resource, tool }) => {
  it("names real tools and accounts, and matches its file name", async () => {
    const { default: generateTests } = (await import(join(evalsDir, path.replace("file://", "")))) as {
      default: () => TestCase[];
    };
    const cases = generateTests();
    expect(cases.length).toBeGreaterThan(0);
    for (const { vars = {}, metadata } of cases) {
      expect(metadata).toMatchObject({ resource, tool });
      if (vars.account === undefined) {
        // Throws when the target or a named distractor is not registered.
        pickTools(vars.target as string, vars.distractors as string[] | undefined);
      } else {
        expect(Object.keys(MOCK_ACCOUNTS)).toContain(vars.account);
        expect((vars.toolNames as string[]).filter((name) => !registered.has(name))).toEqual([]);
      }
      for (const limit of [vars.maxSteps, vars.maxTargetCalls]) {
        expect(limit === undefined || (Number.isInteger(limit) && Number(limit) >= 1)).toBe(true);
      }
    }
  });
});
