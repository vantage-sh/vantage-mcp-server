import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { authorize } from "../../src/auth";
import { isLoopbackRedirect } from "../../src/auth/client-policy";
import type { AppEnv } from "../../src/env";

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@cloudflare/workers-oauth-provider", () => ({ AuthorizationError: class extends Error {} }));

async function consentResponse(
  clientName: string,
  redirectUri: string,
  redirectUris = [redirectUri],
  readOnly = false
) {
  const provider = {
    parseAuthRequest: vi.fn().mockResolvedValue({ clientId: "client-id", redirectUri, scope: ["openid"] }),
    lookupClient: vi.fn().mockResolvedValue({ clientId: "client-id", clientName, redirectUris }),
  };
  const app = new Hono<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>();
  app.get("/authorize", authorize);
  return app.request("https://hosted-mcp-staging.vantage.sh/authorize", {}, {
    AUTH0_CLIENT_SECRET: "test-secret",
    AUTH0_SCOPE: "openid offline_access email",
    ENVIRONMENT: "staging",
    MCP_READ_ONLY: readOnly,
    OAUTH_PROVIDER: provider,
  } as unknown as AppEnv & { OAUTH_PROVIDER: OAuthHelpers });
}

async function consentPage(clientName: string, redirectUri: string, redirectUris = [redirectUri]) {
  return (await consentResponse(clientName, redirectUri, redirectUris)).text();
}

describe("consent screen client warnings", () => {
  it("warns that an unknown remote redirect is unverified and names the host", async () => {
    const html = await consentPage("Acme Cost Reports", "https://attacker.example/cb");
    expect(html).toContain("Unverified application");
    expect(html).toContain("attacker.example");
    expect(html).not.toContain("Local application");
  });

  it("adds a stronger line when an unverified client borrows a well-known name", async () => {
    const html = await consentPage("Claude", "https://attacker.example/cb");
    expect(html).toContain("Unverified application");
    expect(html).toContain("uses the name of a well-known client");
    const plain = await consentPage("Acme Cost Reports", "https://attacker.example/cb");
    expect(plain).not.toContain("uses the name of a well-known client");
  });

  it("shows a milder local-application note for loopback redirects", async () => {
    const html = await consentPage("pi", "http://localhost:3118/callback");
    expect(html).toContain("Local application");
    expect(html).toContain("localhost:3118");
    expect(html).not.toContain("Unverified application");
  });

  it("shows the local-application note for a known name on loopback", async () => {
    const html = await consentPage("Claude Code", "http://localhost:9999/callback");
    expect(html).toContain("Local application");
    expect(html).toContain("localhost:9999");
    expect(html).not.toContain("Unverified application");
    expect(html).not.toContain("well-known client");
  });

  it("describes only read access in read-only mode", async () => {
    const page = await (await consentResponse("Example", "https://app.example/cb", undefined, true)).text();
    expect(page).toContain("This connection is read-only");
    expect(page).not.toContain("Create, change, and delete");
  });

  it("describes the Vantage access being granted", async () => {
    const html = await consentPage("Acme Cost Reports", "https://attacker.example/cb");
    expect(html).toContain("Read cloud cost, usage, and organization data you can access");
    expect(html).toContain("Create, change, and delete Vantage resources, where your account allows it");
    expect(html).toContain("disconnects every MCP client you have");
    expect(html).not.toContain("openid");
    expect(html).not.toContain("offline_access");
  });

  it("shows no notice for a recognised client on its own redirect", async () => {
    const html = await consentPage("Claude", "https://claude.ai/api/mcp/auth_callback");
    expect(html).not.toContain("Unverified application");
    expect(html).not.toContain("Local application");
  });

  it.each([
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "https://chatgpt.com/connector/oauth/test-callback",
  ])("shows no warning for ChatGPT redirecting to %s", async (redirectUri) => {
    const html = await consentPage("ChatGPT", redirectUri);
    expect(html).toContain("ChatGPT");
    expect(html).not.toContain("Unverified application");
    expect(html).not.toContain("uses the name of a well-known client");
    expect(html).not.toContain("Local application");
  });

  it("recognises the selected ChatGPT redirect even when another registered redirect is unknown", async () => {
    const redirectUri = "https://chatgpt.com/connector/oauth/test-callback";
    const html = await consentPage("ChatGPT", redirectUri, [redirectUri, "https://other.example/callback"]);
    expect(html).not.toContain("Unverified application");
    expect(html).not.toContain("uses the name of a well-known client");
  });

  it.each([
    "https://attacker.example/callback",
    "https://chatgpt.com.attacker.example/callback",
    "http://chatgpt.com/connector/oauth/test-callback",
  ])("warns when ChatGPT selects an unrecognised redirect %s", async (redirectUri) => {
    const html = await consentPage("ChatGPT", redirectUri, [
      "https://chatgpt.com/connector/oauth/test-callback",
      redirectUri,
    ]);
    expect(html).toContain("Unverified application");
    expect(html).toContain("uses the name of a well-known client");
    expect(html).toContain(new URL(redirectUri).host);
  });

  it("forbids embedding the consent page in a frame", async () => {
    const response = await consentResponse("Acme Cost Reports", "https://attacker.example/cb");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
  });

  it("escapes the client name", async () => {
    const html = await consentPage("<script>alert(1)</script>", "https://attacker.example/cb");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("isLoopbackRedirect", () => {
  it.each(["http://localhost:3000/cb", "http://127.0.0.1/cb", "http://[::1]:8080/cb"])("accepts %s", (uri) => {
    expect(isLoopbackRedirect(uri)).toBe(true);
  });

  it.each([
    "https://localhost/cb",
    "http://localhost.attacker.example/cb",
    "https://attacker.example/cb",
    "cursor://x/y",
    "nope",
  ])("rejects %s", (uri) => {
    expect(isLoopbackRedirect(uri)).toBe(false);
  });
});
