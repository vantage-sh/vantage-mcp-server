import type { RegisteredTool } from "@modelcontextprotocol/server";

export type ToolHandle = Pick<RegisteredTool, "disable">;
