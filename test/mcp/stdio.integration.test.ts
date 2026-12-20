import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

it.each([
  { version: "2025-11-25", owner: false },
  { version: "2026-07-28", owner: false },
  { version: "2026-07-28", owner: true },
])(
  "serves the bundled SDK v2 stdio server to a $version client (owner=$owner)",
  async ({ version, owner }) => {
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
        versionNegotiation: { mode: version === "2025-11-25" ? "legacy" : { pin: version } },
      }
    );
    try {
      buildSync({
        entryPoints: [resolve("src/local.ts")],
        bundle: true,
        platform: "node",
        target: "node20",
        outfile: bundle,
      });
      const options = {
        command: process.execPath,
        args: [bundle],
        env: { VANTAGE_TOKEN: "stdio-test-token", VANTAGE_API_HOST: `http://127.0.0.1:${address.port}` },
        stderr: "pipe" as const,
      };
      const transport = new StdioClientTransport(options);
      await client.connect(transport);
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      const catalog = await client.listTools();
      expect(catalog.tools.some((tool) => tool.name === "get-myself")).toBe(true);
      expect(catalog.tools.some((tool) => tool.name === "list-access-policies")).toBe(owner);
      expect(catalog.tools.some((tool) => tool.name === "create-billing-rule")).toBe(true);
      expect(catalog.tools.some((tool) => tool.name === "update-custom-calculation")).toBe(true);
      expect(catalog.tools.some((tool) => tool.name === "get-canvas")).toBe(true);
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
      expect(resources.resources.length).toBeGreaterThan(0);
      const resource = await client.readResource({ uri: resources.resources[0].uri });
      expect(resource.contents[0].mimeType).toBe("text/markdown");
    } finally {
      await client.close();
      await new Promise<void>((resolve, reject) => api.close((error) => (error ? reject(error) : resolve())));
      rmSync(dir, { recursive: true, force: true });
    }
  },
  15000
);
