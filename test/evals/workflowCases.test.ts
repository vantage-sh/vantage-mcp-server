import { MockLanguageModelV3 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import assertWorkflow, { type WorkflowExpectation } from "../../evals/_lib/assertWorkflow";
import { buildWorkflowCases, type WorkflowEvalDefinition } from "../../evals/_lib/buildWorkflowCases";
import type { MockAccount } from "../../evals/_lib/mockAccount";
import ToolSelectionProvider from "../../evals/_lib/provider";
import { runToolSelection } from "../../evals/_lib/runToolSelection";
import { LOAD_SKILL_TOOL, parseSkill } from "../../evals/_lib/skills";
import { MOCK_ACCOUNTS } from "../../evals/mocks";
import { scriptedModel } from "./scriptedModel";

const SKILL_MD = `---
name: tidy-folders
description: Creates folders. Load it first.
tools: [list-folders, create-folder]
---

Create the folder, then report its token.`;

vi.mock("../../evals/_lib/skills", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../evals/_lib/skills")>();
  return { ...actual, readSkill: (name: string) => actual.parseSkill(name, SKILL_MD) };
});

const scripted = vi.hoisted(() => ({ model: undefined as unknown }));
vi.mock("../../evals/_lib/models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../evals/_lib/models")>()),
  languageModelFor: () => scripted.model,
}));

function createFoldersAccount(): MockAccount {
  const folders: { token: string; title: string }[] = [];
  return {
    respond: ({ endpoint, method, params }) => {
      if (method !== "POST" || endpoint !== "/v2/folders") return undefined;
      const folder = { token: `fldr_new${folders.length + 1}`, title: (params as { title: string }).title };
      folders.push(folder);
      return { ok: true, data: folder };
    },
    state: () => ({ folders: folders.map(({ token, title }) => ({ token, title })) }),
  };
}

const definition: WorkflowEvalDefinition = {
  workflow: "folders",
  account: "folders",
  tools: ["create-folder", "get-myself"],
  maxSteps: 5,
  scenarios: [
    {
      scenario: "create",
      input: "Create a Finance folder.",
      steps: [{ tools: ["create-folder"] }],
      state: [{ label: "has one folder", path: "folders.length", equals: 1 }],
    },
  ],
};
const createFolder: [string, Record<string, unknown>] = [
  "create-folder",
  { title: "Finance", type: "CostFolder", workspace_token: "wrkspc_0123456789abcdef" },
];

afterEach(() => {
  delete MOCK_ACCOUNTS.folders;
});

describe("buildWorkflowCases", () => {
  it("runs each prompt once when there is no skill", () => {
    const cases = buildWorkflowCases(definition);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      vars: { toolNames: ["create-folder", "get-myself"], account: "folders", maxSteps: 5 },
      metadata: { tool: "folders", resource: "workflows", phrasing: "workflow", scenario: "create" },
    });
    expect(cases[0].vars).not.toHaveProperty("skill");
  });

  it("runs each prompt with and without a skill, with the same Vantage tools", () => {
    const [withSkill, without] = buildWorkflowCases({ ...definition, skill: "tidy-folders" });
    expect(withSkill).toMatchObject({ vars: { skill: "tidy-folders" }, metadata: { phrasing: "with-skill" } });
    expect(without.metadata?.phrasing).toBe("without-skill");
    expect(without.vars).not.toHaveProperty("skill");
    expect(withSkill.vars?.toolNames).toEqual(["list-folders", "create-folder", "get-myself"]);
    expect(without.vars?.toolNames).toEqual(withSkill.vars?.toolNames);
  });

  it("rejects a scenario that checks nothing about the outcome", () => {
    const build = (expectation: WorkflowExpectation) =>
      buildWorkflowCases({ ...definition, scenarios: [{ scenario: "empty", input: "Do it.", ...expectation }] });
    expect(() => build({ forbiddenTools: ["get-myself"] })).toThrow("needs at least one step, positive state check");
    const negative = [{ label: "no Finance", path: "folders.0.title", notMatches: "Finance" }];
    expect(() => build({ state: negative })).toThrow("positive state check");
    expect(() => build({ steps: [{ tools: [] }] })).toThrow("a step with no tools");
    // Without the skill, this scenario would have nothing left to check.
    const skillOnly = [{ label: "links to the folder", matches: "/go/", skillOnly: true }];
    expect(() => build({ answer: skillOnly })).toThrow("that is not skillOnly");
    expect(build({ answer: [...skillOnly, { label: "names it", matches: "Finance" }] })).toHaveLength(1);
  });

  it("rejects checks on tools the model is not given", () => {
    const [scenario] = definition.scenarios;
    const build = (changes: WorkflowExpectation) =>
      buildWorkflowCases({ ...definition, scenarios: [{ ...scenario, ...changes }] });
    expect(() => build({ forbiddenTools: ["delete-foldr"] })).toThrow("not in `tools`: delete-foldr");
    expect(() => build({ steps: [{ tools: ["create-folder", "update-folder"] }] })).toThrow("update-folder");
  });
});

describe("parseSkill", () => {
  it("reads the description and tools, and rejects frontmatter without them", () => {
    expect(parseSkill("tidy-folders", SKILL_MD)).toMatchObject({
      description: "Creates folders. Load it first.",
      tools: ["list-folders", "create-folder"],
    });
    const quoted = SKILL_MD.replace("[list-folders, create-folder]", `["list-folders", 'create-folder']`);
    expect(parseSkill("tidy-folders", quoted).tools).toEqual(["list-folders", "create-folder"]);
    const windows = parseSkill("tidy-folders", SKILL_MD.replaceAll("\n", "\r\n"));
    expect(windows).toMatchObject({
      description: "Creates folders. Load it first.",
      tools: ["list-folders", "create-folder"],
    });
    expect(() => parseSkill("broken", "---\nname: broken\n---")).toThrow("src/skills/broken/SKILL.md");
  });
});

describe("running a workflow", () => {
  it("runs real handlers against the account, offers the skill, and scores what was left behind", async () => {
    const [test] = buildWorkflowCases({ ...definition, skill: "tidy-folders" });
    const skill = parseSkill("tidy-folders", SKILL_MD);
    const model = scriptedModel([[LOAD_SKILL_TOOL, { name: skill.name }], createFolder], "Created fldr_new1.");
    const output = await runToolSelection({
      prompt: String(test.vars?.prompt),
      model,
      toolNames: test.vars?.toolNames as string[],
      account: createFoldersAccount(),
      maxSteps: 5,
      skill,
    });
    expect(output.state).toEqual({ folders: [{ token: "fldr_new1", title: "Finance" }] });
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain("Create the folder, then report its token.");
    expect(assertWorkflow(output, { vars: test.vars })).toMatchObject({ pass: true, score: 1 });
  });

  it("fails a run that hits maxSteps while still calling tools", async () => {
    const [test] = buildWorkflowCases({
      ...definition,
      scenarios: [
        { scenario: "cut-off", input: "Is it Finance?", answer: [{ label: "names it", matches: "Finance" }] },
      ],
    });
    const model = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          { type: "text", text: "Let me check whether Finance exists." },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: createFolder[0],
            input: JSON.stringify(createFolder[1]),
          },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      }),
    });
    const output = await runToolSelection({
      prompt: "Is it Finance?",
      model,
      toolNames: definition.tools,
      account: createFoldersAccount(),
      maxSteps: 1,
    });
    expect(assertWorkflow(output, { vars: test.vars })).toMatchObject({
      pass: false,
      reason: expect.stringContaining("Failed: finishes with an answer."),
    });
  });

  it("keeps the calls and fails the run when the account cannot report its state", async () => {
    const [test] = buildWorkflowCases(definition);
    const account: MockAccount = {
      ...createFoldersAccount(),
      state: () => {
        throw new Error("no filter");
      },
    };
    const output = await runToolSelection({
      prompt: "Create a Finance folder.",
      model: scriptedModel([createFolder], "Done."),
      toolNames: definition.tools,
      account,
      maxSteps: 5,
    });
    expect(output.toolCalls).toHaveLength(1);
    expect(assertWorkflow(output, { vars: test.vars })).toMatchObject({
      pass: false,
      reason: expect.stringContaining("state() threw: no filter"),
    });
  });

  it("does not count a call the tool's schema rejects as a step", async () => {
    const [test] = buildWorkflowCases({
      ...definition,
      scenarios: [{ scenario: "invalid", input: "Create a folder.", steps: [{ tools: ["create-folder"] }] }],
    });
    const output = await runToolSelection({
      prompt: "Create a folder.",
      model: scriptedModel([["create-folder", { title: 42 }]], "Done."),
      toolNames: definition.tools,
      account: createFoldersAccount(),
      maxSteps: 5,
    });
    expect(output.toolCalls[0].error).toContain("Invalid input for tool create-folder");
    expect(assertWorkflow(output, { vars: test.vars })).toMatchObject({
      pass: false,
      reason: expect.stringContaining("step 1: create-folder"),
    });
  });

  it("fails a request the account does not model", async () => {
    const [test] = buildWorkflowCases(definition);
    const output = await runToolSelection({
      prompt: "Create a Finance folder.",
      model: scriptedModel([["get-myself", {}], createFolder], "Done."),
      toolNames: definition.tools,
      account: createFoldersAccount(),
      maxSteps: 5,
    });
    expect(assertWorkflow(output, { vars: test.vars }).reason).toContain("modeled by the mock account");
  });

  it("gives every provider call a fresh account, and names one that does not exist", async () => {
    const [test] = buildWorkflowCases(definition);
    const provider = new ToolSelectionProvider({ config: { modelId: "claude-opus-5" } });
    const call = () => {
      scripted.model = scriptedModel([createFolder], "Done.");
      return provider.callApi("Create a Finance folder.", {
        vars: test.vars,
        prompt: { raw: "", label: "" },
      } as Parameters<typeof provider.callApi>[1]);
    };
    expect((await call()).error).toContain("not a mock account: folders");

    MOCK_ACCOUNTS.folders = createFoldersAccount;
    for (const response of [await call(), await call()]) {
      expect(assertWorkflow(response.output, { vars: test.vars })).toMatchObject({ pass: true });
    }
  });
});
