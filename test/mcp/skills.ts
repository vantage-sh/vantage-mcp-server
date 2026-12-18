import { createHash } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import { SKILLS_EXTENSION_ID, SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { expect } from "vitest";
import { investigateCostAnomaly } from "../../src/mcp/skills";

export const skillCapabilities = { extensions: { [SKILLS_EXTENSION_ID]: {} } };
const directory = "skill://vantage/investigate-cost-anomaly";
const uri = `${directory}/SKILL.md`;

export async function verifySkillCatalog(client: Client) {
  const skills = new SkillsClient(client);
  expect(skills.supported).toBe(true);
  expect(skills.directoryRead).toBe(true);
  const listing = await skills.list();
  const file = {
    uri,
    size: Buffer.byteLength(investigateCostAnomaly),
    digest: `sha256:${createHash("sha256").update(investigateCostAnomaly).digest("hex")}`,
  };
  expect(listing.skills).toEqual([
    {
      uri,
      frontmatter: { name: "investigate-cost-anomaly", description: expect.stringContaining("cost anomaly") },
      resources: [file],
    },
  ]);
  expect((await client.listResources()).resources).toContainEqual(
    expect.objectContaining({ uri, mimeType: "text/markdown" })
  );
  const { skill } = await skills.get(uri);
  expect(skill).toEqual(listing.skills[0]);
  expect(await skills.read(skill)).toMatchObject({ verified: true, text: investigateCostAnomaly });
  expect((await skills.readDirectory(directory)).resources).toMatchObject([{ uri, mimeType: "text/markdown" }]);

  await expect(skills.get("skill://vantage/unknown/SKILL.md")).rejects.toMatchObject({ code: -32602 });
  for (const path of ["unknown.md", "%2e%2e/unknown.md"]) {
    await expect(client.readResource({ uri: `${directory}/${path}` })).rejects.toMatchObject({ code: -32602 });
  }
  await expect(
    skills.read({ ...skill, resources: [{ ...file, digest: `sha256:${"0".repeat(64)}` }] })
  ).rejects.toMatchObject({ reason: "digest" });
  await expect(skills.read({ ...skill, resources: [{ ...file, size: file.size + 1 }] })).rejects.toMatchObject({
    reason: "size",
  });
  await expect(
    skills.read({ ...skill, frontmatter: { ...skill.frontmatter, description: "Changed" } })
  ).rejects.toMatchObject({ reason: "frontmatter" });
}
