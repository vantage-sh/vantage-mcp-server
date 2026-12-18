import { afterEach, describe, expect, it, vi } from "vitest";
import assertWorkflow from "../../evals/_lib/assertWorkflow";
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
    const scenarios = [{ scenario: "empty", input: "Do it.", forbiddenTools: ["delete-folder"] }];
    expect(() => buildWorkflowCases({ ...definition, scenarios })).toThrow("at least one steps, state or answer check");
  });
});

describe("parseSkill", () => {
  it("reads the description and tools, and rejects frontmatter without them", () => {
    expect(parseSkill("tidy-folders", SKILL_MD)).toMatchObject({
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
