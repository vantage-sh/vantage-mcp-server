import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSkillCatalog } from "./mcp/skills";
import { startStdio } from "./mcp/stdio";

// Running directly under tsx skips the bundler's text loader.
const markdown = readFileSync(join(__dirname, "skills/anomaly-investigation/SKILL.md"), "utf8");
startStdio(createSkillCatalog(markdown));
