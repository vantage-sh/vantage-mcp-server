import { DurableObject } from "cloudflare:workers";
import OAuthProvider, { type OAuthHelpers, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { Hono } from "hono";
import { authorize, callback, confirmConsent, tokenExchangeCallback } from "./auth";
import {
  claimsUnrecognisedBrand,
  describeRedirectTarget,
  isRecognisedClient,
  validateClientRegistration,
} from "./auth/client-policy";
import { resolveVantageToken } from "./auth/external-token";
import { createAuthRouter } from "./auth/request-router";
import { resourceMetadataOptions } from "./auth/resource-metadata";
import type { AppEnv } from "./env";
import homepage from "./homepage";
import { logger } from "./logger";
import { statelessMcpHandler } from "./mcp/stateless";
import { tracer } from "./tracing";

// These match @cloudflare/workers-oauth-provider 1.5.0 defaults as of 2026-12-17.
// New dynamic client registrations expire after 90 days unless renewed by the provider.
const CLIENT_REGISTRATION_TTL_SECONDS = 90 * 24 * 60 * 60;
// Refresh tokens expire 30 days after the initial code exchange, even if rotated.
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

// Production may still have a VantageMCP namespace. Keep its export until
// retirement is confirmed. All MCP requests use the stateless handler.
export class VantageMCP extends DurableObject {}

// Initialize the Hono app with the routes for the OAuth Provider.
const app = new Hono<{ Bindings: AppEnv & { OAUTH_PROVIDER: OAuthHelpers } }>();

app.get("/authorize", authorize);
app.post("/authorize/consent", confirmConsent);
app.get("/callback", callback);

app.get("/", (ctx) => {
  return ctx.html(homepage());
});

function createOAuthProvider(env: AppEnv): OAuthProvider<AppEnv> {
  const oauthOptions: OAuthProviderOptions<AppEnv> = {
    ...resourceMetadataOptions(env),
    apiHandlers: { "/mcp": statelessMcpHandler },
    // Keep supporting registered native callbacks such as cursor://.
    allowPrivateUseRedirectUris: true,
    authorizeEndpoint: "/authorize",
    clientRegistrationCallback: ({ clientMetadata }) => {
      const description = validateClientRegistration(clientMetadata);
      const redirectUris = Array.isArray(clientMetadata.redirect_uris)
        ? clientMetadata.redirect_uris.filter((u): u is string => typeof u === "string")
        : [];
      const clientName = typeof clientMetadata.client_name === "string" ? clientMetadata.client_name : undefined;
      // Attacker-controlled input: log the name truncated and only redirect hosts, never full URIs.
      logger
        .withTags({
          oauth_client_name: clientName?.slice(0, 100),
          oauth_client_recognised: isRecognisedClient(clientName, redirectUris),
          oauth_redirect_hosts: redirectUris.map(describeRedirectTarget).join(","),
          oauth_registration_outcome: description ? "rejected" : "accepted",
          oauth_registration_reason:
            description ??
            (claimsUnrecognisedBrand(clientName, redirectUris) ? "brand_name_unrecognised_redirect" : undefined),
        })
        .info("OAuth client registration");
      if (description) {
        return { code: "invalid_client_metadata", description };
      }
    },
    clientRegistrationTTL: CLIENT_REGISTRATION_TTL_SECONDS,
    clientRegistrationEndpoint: "/register",
    defaultHandler: app,
    onError: ({ code, description, headers, internal, status }) => {
      const tags = {
        oauth_error_code: code,
        oauth_error_status: status,
        oauth_error_category: internal?.category,
        oauth_error_reason: internal?.reason,
      };
      logger.withTags(tags).error("OAuth error response", description);
      Sentry.captureMessage("OAuth error response", {
        level: "error",
        tags,
        extra: {
          description,
          headers,
          internal,
        },
      });
    },
    refreshTokenTTL: REFRESH_TOKEN_TTL_SECONDS,
    resolveExternalToken: resolveVantageToken,
    tokenEndpoint: "/token",
    tokenExchangeCallback,
  };
  return new OAuthProvider<AppEnv>(oauthOptions);
}

// Pass the active Worker span to the SDK so tool and initialization logs
// share the incoming request's trace.
function withActiveTrace(request: Request): Request {
  const traceHeaders = tracer.getTraceHeaders();
  if (!traceHeaders) return request;

  const headers = new Headers(request.headers);
  headers.set("traceparent", traceHeaders.traceparent);
  if (traceHeaders.tracestate) {
    headers.set("tracestate", traceHeaders.tracestate);
  }
  return new Request(request, { headers });
}

const fetchHandler = async (request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> => {
  const tracedRequest = withActiveTrace(request);
  if (env.ENVIRONMENT === "development" && env.VANTAGE_MCP_TOKEN) {
    // Preserve the local development override, which bypasses OAuth.
    return statelessMcpHandler.fetch(tracedRequest, env, ctx);
  }

  const oauthProvider = createOAuthProvider(env);
  const authRouter = createAuthRouter(oauthProvider, statelessMcpHandler);

  const sentryHandler = Sentry.withSentry((env: AppEnv) => {
    const { id: versionId } = env.CF_VERSION_METADATA;
    return {
      dsn: env.SENTRY_DSN,
      release: versionId,
      // Adds request headers and IP for users, for more info visit:
      // https://docs.sentry.io/platforms/javascript/guides/cloudflare/configuration/options/#sendDefaultPii
      sendDefaultPii: false,

      // Set tracesSampleRate to 1.0 to capture 100% of spans for tracing.
      // Learn more at
      // https://docs.sentry.io/platforms/javascript/configuration/options/#traces-sample-rate
      tracesSampleRate: 1.0,
    };
  }, authRouter);

  return sentryHandler.fetch!(tracedRequest as any, env, ctx);
};

export default {
  fetch: tracer.wrapFetchHandler<AppEnv>(fetchHandler),
};
