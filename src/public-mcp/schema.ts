import { z } from "zod";

export const MCP_TOOL_NAME = /^[a-z][a-z0-9_-]{0,63}$/u;

export const RESERVED_PUBLIC_MCP_TOOLS = new Set([
  "paseo_list_triggers",
  "paseo_run_trigger",
  "paseo_get_run",
]);

export const TriggerMcpConfigSchema = z
  .object({
    expose: z.boolean().default(false).meta({
      description: "When true, expose this manual.run trigger as a first-class tool on /api/mcp.",
    }),
    tool_name: z.string().regex(MCP_TOOL_NAME).optional().meta({
      description: "Optional MCP tool name override (defaults to trigger_<name>).",
    }),
    description: z.string().trim().min(1).max(500).optional().meta({
      description: "Description shown to external MCP clients in tools/list.",
    }),
  })
  .strict()
  .meta({
    description: "Optional exposure of a manual.run trigger as an MCP tool on /api/mcp.",
  });

export type TriggerMcpConfig = z.infer<typeof TriggerMcpConfigSchema>;

/** Derives a safe MCP tool name from a trigger name and optional override, avoiding reserved names. */
export function resolveTriggerMcpToolName(triggerName: string, override?: string): string {
  if (
    override !== undefined &&
    MCP_TOOL_NAME.test(override) &&
    !RESERVED_PUBLIC_MCP_TOOLS.has(override)
  ) {
    return override;
  }
  const normalized = triggerName
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "");
  const candidate = `trigger_${normalized || "run"}`.slice(0, 64);
  return RESERVED_PUBLIC_MCP_TOOLS.has(candidate) ? `${candidate}_tool` : candidate;
}
