import { memorySkillFiles, type SkillCatalog, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";

// Only static, public guidance belongs here. Core checks access on each tool call.
export function createSkillCatalog(markdown: string) {
  let catalog: Promise<SkillCatalog> | undefined;
  return () => {
    catalog ??= SkillsExtension.load(memorySkillFiles({ "anomaly-investigation/SKILL.md": markdown }), {
      prefix: "vantage",
      strict: true,
    });
    return catalog;
  };
}
