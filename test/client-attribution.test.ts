import { afterEach, describe, expect, it, vi } from "vitest";
import { logInitializedClient } from "../src/client-attribution";
import { logger } from "../src/logger";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MCP client initialization attribution", () => {
  const server = { getClientVersion: () => ({ name: "attribution-client", version: "4.5.6" }) };

  it("logs client, transport and trace from the initialization request", () => {
    const info = vi.fn();
    const withTags = vi.spyOn(logger, "withTags").mockReturnValue({ info } as unknown as typeof logger);
    const traceId = "012045e13ff5466d621637c8ee2b3266";
    const spanId = "4f9c1a2b3c4d5e6f";
    logInitializedClient(server, "streamable-http", { traceparent: `00-${traceId}-${spanId}-01` });
    expect(withTags).toHaveBeenCalledTimes(1);
    expect(withTags.mock.calls[0][0]).toMatchObject({
      mcp_transport: "streamable-http",
      mcp_client_name: "attribution-client",
      mcp_client_version: "4.5.6",
      trace_id: traceId,
      span_id: spanId,
      "dd.trace_id": BigInt(`0x${traceId.slice(-16)}`).toString(),
      "dd.span_id": BigInt(`0x${spanId}`).toString(),
    });
    expect(info).toHaveBeenCalledWith("MCP client initialized");
  });

  it("skips logging when the client is unknown", () => {
    const withTags = vi.spyOn(logger, "withTags");
    logInitializedClient({ getClientVersion: () => undefined }, "streamable-http");
    expect(withTags).not.toHaveBeenCalled();
  });

  it("does not break initialization when logging throws", () => {
    vi.spyOn(logger, "withTags").mockImplementation(() => {
      throw new Error("logger unavailable");
    });
    expect(() => logInitializedClient(server, "streamable-http")).not.toThrow();
  });
});
