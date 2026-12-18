import { WorkersLogger } from "workers-tagged-logger";

export type LogTagHints = {
  mcp_client_name?: string;
  mcp_client_version?: string;
  /** MCP transport for the session: "streamable-http" or "rpc". */
  mcp_transport?: string;
  endpoint?: string;
  method?: string;
  oauth_error_category?: string;
  oauth_error_code?: string;
  oauth_error_reason?: string;
  oauth_error_status?: number;
  /** Why the Vantage API refused an Auth0 login at the OAuth callback. */
  oauth_core_access?: "denied" | "payment_required" | "unavailable";
  oauth_client_name?: string;
  oauth_client_recognised?: boolean;
  oauth_redirect_hosts?: string;
  oauth_registration_outcome?: "accepted" | "rejected";
  oauth_registration_reason?: string;
  ok?: boolean;
  /** JSON-serialized API error payload for failed Vantage calls. */
  api_errors?: string;
  trace_id?: string;
  span_id?: string;
  "dd.trace_id"?: string;
  "dd.span_id"?: string;
  "otel.trace_id"?: string;
  "otel.span_id"?: string;
};

export const logger = new WorkersLogger<LogTagHints>();
