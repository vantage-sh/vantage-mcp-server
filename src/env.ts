// Widen literals generated from the development bindings for deployed Workers.
export type AppEnv = Omit<Env, "ENVIRONMENT" | "MCP_READ_ONLY"> & {
  MCP_READ_ONLY: boolean;
  ENVIRONMENT: "development" | "staging" | "production";
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_HEADERS?: string;
  OTEL_RESOURCE_ATTRIBUTES?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_SERVICE_VERSION?: string;
  OTEL_TRACES_SAMPLE_RATE?: string;
};
