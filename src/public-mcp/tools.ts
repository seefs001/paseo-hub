import { parseDocument } from "yaml";
import { z } from "zod";
import type {
  OutputToolDefinition,
  OutputToolSchemaNode,
} from "../execution-capabilities/outputs.js";
import type { PublicAuthorization, PublicOperations } from "../public-operations/index.js";
import { TriggerDocumentSchema, type TriggerDocument } from "../triggers/configuration/schema.js";
import { MAX_MCP_WAIT_SECONDS } from "./run-reader.js";
import { resolveTriggerMcpToolName } from "./schema.js";

export interface CallableManualTrigger {
  id: string;
  name: string;
  description: string;
  exposedAsTool: boolean;
  toolName: string;
  inputs: NonNullable<TriggerDocument["inputs"]>;
  outputSchema: Record<string, unknown> | undefined;
  daemon: string;
  cwd: string;
}

export const ListTriggersArgsSchema = z.strictObject({
  query: z.string().trim().min(1).max(200).optional(),
});

export const RunTriggerArgsSchema = z.strictObject({
  trigger: z.string().trim().min(1).max(200),
  project_slug: z.string().trim().min(1).max(100).optional(),
  input: z.unknown().optional(),
  delivery_key: z.string().trim().min(1).max(200).optional(),
  wait_seconds: z.number().min(0).max(MAX_MCP_WAIT_SECONDS).optional(),
});

export const GetRunArgsSchema = z.strictObject({
  trigger_run_id: z.string().uuid(),
  wait_seconds: z.number().min(0).max(MAX_MCP_WAIT_SECONDS).optional(),
});

export const STATIC_PUBLIC_MCP_TOOLS: readonly OutputToolDefinition[] = [
  {
    name: "paseo_list_triggers",
    description:
      "List enabled manual.run triggers in this Paseo Hub organization, including their input definitions, target daemon, and whether they are exposed as dedicated MCP tools.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Optional case-insensitive substring filter on trigger name or description.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "paseo_run_trigger",
    description:
      "Dispatch an enabled manual.run trigger to its configured daemon (such as your local DSH plugin). Pass wait_seconds (0 to 55) to wait for completion before returning, or pass 0 to return a triggerRunId immediately. Reuse delivery_key across retries for idempotency.",
    inputSchema: {
      type: "object",
      properties: {
        trigger: {
          type: "string",
          description: "The manual.run trigger name to dispatch.",
        },
        project_slug: {
          type: "string",
          description:
            "Optional project slug (only needed for legacy project bundle triggers; organization triggers resolve by name automatically).",
        },
        input: {
          description:
            "Input payload passed to the trigger: a JSON object matching the trigger's declared inputs, or a freeform string.",
        },
        delivery_key: {
          type: "string",
          description:
            "Optional idempotency key. Reusing the same delivery_key on retries resolves to the same run instead of launching a duplicate session.",
        },
        wait_seconds: {
          type: "number",
          minimum: 0,
          maximum: MAX_MCP_WAIT_SECONDS,
          description:
            "Seconds to wait for the run to finish before returning (default 0, max 55). If still running when the wait expires, call paseo_get_run with the returned triggerRunId.",
        },
      },
      required: ["trigger"],
      additionalProperties: false,
    },
  },
  {
    name: "paseo_get_run",
    description:
      "Check status and read the final output and journal of a Paseo Hub trigger run. Supports bounded long-polling via wait_seconds (0 to 55).",
    inputSchema: {
      type: "object",
      properties: {
        trigger_run_id: {
          type: "string",
          description:
            "The triggerRunId returned by paseo_run_trigger or a dedicated trigger tool.",
        },
        wait_seconds: {
          type: "number",
          minimum: 0,
          maximum: MAX_MCP_WAIT_SECONDS,
          description:
            "Seconds to long-poll for completion before returning current status (default 0, max 55).",
        },
      },
      required: ["trigger_run_id"],
      additionalProperties: false,
    },
  },
];

/** Discovers enabled manual.run triggers in the organization and resolves collision-free MCP tool names. */
export async function listCallableManualTriggers(
  operations: PublicOperations,
  authorization: PublicAuthorization,
): Promise<CallableManualTrigger[]> {
  const listed = await operations.listTriggers(authorization, { includeYaml: true });
  if (listed.status !== "listed") return [];

  const parsed: CallableManualTrigger[] = [];
  const usedNames = new Set<string>();

  for (const item of listed.triggers) {
    if (!item.enabled || item.yaml === undefined) continue;
    const document = parseTriggerYaml(item.yaml);
    if (document === undefined || !Object.hasOwn(document.on, "manual.run")) continue;

    const exposedAsTool = document.mcp?.expose === true;
    const preferredName = resolveTriggerMcpToolName(document.name, document.mcp?.tool_name);
    const toolName = usedNames.has(preferredName)
      ? resolveTriggerMcpToolName(document.name)
      : preferredName;
    if (exposedAsTool) usedNames.add(toolName);

    const targetSummary = summarizeTarget(document.run);
    parsed.push({
      id: item.id,
      name: document.name,
      description:
        document.mcp?.description ??
        `Run Paseo Hub trigger "${document.name}" on daemon "${targetSummary.daemon}".`,
      exposedAsTool,
      toolName,
      inputs: document.inputs ?? {},
      outputSchema: document.run.output?.schema,
      daemon: targetSummary.daemon,
      cwd: targetSummary.cwd,
    });
  }

  return parsed;
}

/** Projects an opt-in manual.run trigger into a first-class MCP tool definition. */
export function buildDynamicTriggerToolDefinition(
  trigger: CallableManualTrigger,
): OutputToolDefinition {
  const inputEntries = Object.entries(trigger.inputs);
  const properties: Record<string, OutputToolSchemaNode> = {};
  const required: string[] = [];

  if (inputEntries.length > 0) {
    for (const [name, definition] of inputEntries) {
      const schema: OutputToolSchemaNode = {
        type: definition.type,
        ...(definition.choices === undefined ? {} : { enum: [...definition.choices] }),
        ...(definition.default === undefined ? {} : { default: definition.default }),
      };
      properties[name] = schema;
      if (definition.required === true && definition.default === undefined) {
        required.push(name);
      }
    }
  } else {
    properties["input"] = {
      description: "Optional freeform string or JSON payload passed as paseo.event.manual.input.",
    };
  }

  properties["_delivery_key"] = {
    type: "string",
    description: "Optional idempotency key to prevent duplicate runs on retry.",
  };
  properties["_wait_seconds"] = {
    type: "number",
    minimum: 0,
    maximum: MAX_MCP_WAIT_SECONDS,
    description:
      "Seconds to wait for completion before returning (default 20, max 55). Pass 0 to return triggerRunId immediately.",
  };

  return {
    name: trigger.toolName,
    description: `${trigger.description} Runs via Paseo Hub on daemon "${trigger.daemon}".`,
    inputSchema: {
      type: "object",
      properties,
      ...(required.length === 0 ? {} : { required }),
      additionalProperties: false,
    },
  };
}

function summarizeTarget(run: TriggerDocument["run"]): {
  daemon: string;
  cwd: string;
} {
  if (run.targets === undefined) {
    return { daemon: run.target.daemon, cwd: run.target.cwd };
  }
  const entries = Object.entries(run.targets.choices);
  const daemons = [...new Set(entries.map(([, item]) => item.daemon))];
  const cwds = entries.map(([name, item]) => `${name}:${item.cwd}`);
  return {
    daemon: daemons.join(", ") || run.target.daemon,
    cwd: cwds.join(", ") || run.target.cwd,
  };
}

function parseTriggerYaml(yaml: string): TriggerDocument | undefined {
  try {
    const document = parseDocument(yaml, { compat: ["timestamp"] });
    if (document.errors.length > 0) return undefined;
    const parsed = TriggerDocumentSchema.safeParse(document.toJS());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
