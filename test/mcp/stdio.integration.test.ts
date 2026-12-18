import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";
import { skillCapabilities, verifySkillCatalog } from "./skills";

it.each([
  { entry: "tsx", version: "2025-11-25", owner: false, skills: true },
  { entry: "bundled", version: "2025-11-25", owner: false, skills: true },
  { entry: "bundled", version: "2026-07-28", owner: false, skills: true },
  { entry: "bundled", version: "2026-07-28", owner: true, skills: false },
])(
  "serves the $entry SDK v2 stdio server to a $version client (owner=$owner)",
  async ({ entry, version, owner, skills }) => {
    const requests: { path: string; authorization: string | undefined }[] = [];
    const api = createServer((req, res) => {
      requests.push({ path: req.url!, authorization: req.headers.authorization });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ is_account_owner: owner, workspaces: [], name: "Test User" }));
    });
    await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
    const address = api.address();
    if (!address || typeof address === "string") throw new Error("Missing API address");
    const dir = mkdtempSync(join(tmpdir(), "mcp-stdio-"));
    const bundle = join(dir, "index.cjs");
    const client = new Client(
      { name: "stdio-test", version: "1" },
      {
        capabilities: skills ? skillCapabilities : {},
        versionNegotiation: { mode: version === "2025-11-25" ? "legacy" : { pin: version } },
      }
    );
    try {
      if (entry === "bundled") {
        buildSync({
          entryPoints: [resolve("src/local-bundled.ts")],
          bundle: true,
          platform: "node",
          target: "node20",
          outfile: bundle,
        });
      }
      const options = {
        command: process.execPath,
        args: entry === "bundled" ? [bundle] : ["--import", "tsx", resolve("src/local.ts")],
        env: { VANTAGE_TOKEN: "stdio-test-token", VANTAGE_API_HOST: `http://127.0.0.1:${address.port}` },
        stderr: "pipe" as const,
      };
      const transport = new StdioClientTransport(options);
      let skillListResult: unknown;
      transport.onmessage = (message) => {
        if ("result" in message && "skills" in message.result) skillListResult = message.result;
      };
      await client.connect(transport);
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      if (skills) {
        await verifySkillCatalog(client);
        if (version === "2026-07-28") {
          expect(skillListResult).toMatchObject({ resultType: "complete", ttlMs: 0, cacheScope: "private" });
        } else {
          expect(skillListResult).toHaveProperty("skills");
          expect(skillListResult).not.toHaveProperty("ttlMs");
          expect(skillListResult).not.toHaveProperty("cacheScope");
        }
      }
      const catalog = await client.listTools();
      expect(catalog.tools.some((tool) => tool.name === "get-myself")).toBe(true);
      expect(catalog.tools.some((tool) => tool.name === "list-access-policies")).toBe(owner);
      const result = await client.callTool({ name: "get-myself" });
      expect(result).toMatchObject({ isError: false });
      expect(result.content).toEqual([
        { type: "text", text: JSON.stringify({ is_account_owner: owner, workspaces: [], name: "Test User" }, null, 2) },
      ]);
      // The 2026 protocol probes server/discover in a separate process. Each
      // process runs the startup gating probes (/v2/me and /v2/ai_usage_reports?limit=1)
      // once, and get-myself makes the final /v2/me request.
      const startupProbes = version === "2025-11-25" ? 1 : 2;
      expect(requests.every((r) => r.authorization === "Bearer stdio-test-token")).toBe(true);
      expect(requests.filter((r) => r.path === "/v2/me")).toHaveLength(startupProbes + 1);
      expect(requests.filter((r) => r.path === "/v2/ai_usage_reports?limit=1")).toHaveLength(startupProbes);
      expect(requests).toHaveLength(startupProbes * 2 + 1);
      const resources = await client.listResources();
      const vql = resources.resources.find((resource) => resource.uri.startsWith("file://vantage/vql/"));
      expect(vql).toBeDefined();
      const resource = await client.readResource({ uri: vql!.uri });
      expect(resource.contents[0].mimeType).toBe("text/markdown");
    } finally {
      await client.close();
      await new Promise<void>((resolve, reject) => api.close((error) => (error ? reject(error) : resolve())));
      rmSync(dir, { recursive: true, force: true });
    }
  },
  15000
);
