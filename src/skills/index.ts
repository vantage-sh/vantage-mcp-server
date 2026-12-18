// Vite uses ?raw and esbuild (including Wrangler) uses the text import attribute.

import { createSkillCatalog } from "../mcp/skills";
import anomalyInvestigation from "./anomaly-investigation/SKILL.md?raw" with { type: "text" };

export const getSkillCatalog = createSkillCatalog(anomalyInvestigation);
