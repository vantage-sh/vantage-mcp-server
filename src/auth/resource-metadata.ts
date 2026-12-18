import type { OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import type { AppEnv } from "../env";

/**
 * Use the configured callback origin for discovery and token audiences.
 */
export function resourceMetadataOptions(
  env: Pick<AppEnv, "SELF_CALLBACK_URL">
): Pick<OAuthProviderOptions, "clientIdMetadataDocumentEnabled" | "resourceMetadata"> {
  const origin = new URL(env.SELF_CALLBACK_URL).origin;
  return {
    clientIdMetadataDocumentEnabled: origin.startsWith("https:"),
    resourceMetadata: {
      resource: new URL("/mcp", origin).href,
      // The provider permits local HTTP discovery only via its default issuer.
      ...(origin.startsWith("https:") ? { authorization_servers: [origin] } : {}),
      bearer_methods_supported: ["header"],
      resource_name: "Vantage Hosted MCP Server",
    },
  };
}
