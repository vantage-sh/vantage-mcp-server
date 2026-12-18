import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tool } from "ai";
import z from "zod/v4";

/** Stands in for the skill loader that MCP hosts provide. It is not a Vantage tool. */
export const LOAD_SKILL_TOOL = "load-skill";

export type EvalSkill = { name: string; description: string; tools: string[]; markdown: string };

/** Reads the same SKILL.md the MCP server publishes. */
export function readSkill(name: string): EvalSkill {
  const path = join(dirname(fileURLToPath(import.meta.url)), "../../src/skills", name, "SKILL.md");
  return parseSkill(name, readFileSync(path, "utf8"));
}

export function parseSkill(name: string, markdown: string): EvalSkill {
  const frontmatter = markdown.replaceAll("\r\n", "\n").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2");
  const description = frontmatter.match(/^description: (.+)$/m)?.[1];
  const tools = frontmatter.match(/^tools: \[(.+)\]$/m)?.[1].split(",");
  if (!description || !tools) {
    throw new Error(`src/skills/${name}/SKILL.md needs one-line \`description:\` and \`tools: [a, b]\` frontmatter.`);
  }
  return { name, description: unquote(description), tools: tools.map(unquote), markdown };
}

export function loadSkillTool(skill: EvalSkill) {
  return tool({
    description: `Load the instructions for a skill. Available skills:\n- ${skill.name}: ${skill.description}`,
    inputSchema: z.object({ name: z.string().describe("Name of the skill to load") }),
    strict: false,
    execute: async ({ name }) =>
      name === skill.name ? skill.markdown : { isError: true, errors: [{ message: `Unknown skill: ${name}` }] },
  });
}
