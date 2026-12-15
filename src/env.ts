// Omit the ENVIRONMENT that is hardcoded into the Wrangler config
export type AppEnv = Omit<Env, "ENVIRONMENT"> & {
  ENVIRONMENT: "development" | "staging" | "production";
  MCP_OAUTH_METADATA_ENABLED?: string;
  MCP_STATELESS_ENABLED?: string;
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_HEADERS?: string;
  OTEL_RESOURCE_ATTRIBUTES?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_SERVICE_VERSION?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;
};
