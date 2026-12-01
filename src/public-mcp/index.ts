import { randomUUID } from "node:crypto";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import type { ApiKeyScope } from "../auth/api-key-contract.js";
import type { OperationAuthenticator } from "../auth/operation-auth.js";
import type { Database } from "../db/types.js";
import { reportFailure } from "../failures/index.js";
import { registerResponseLifecycle } from "../http/response-lifecycle.js";
import type { PublicApiComposition } from "../public-api/index.js";
import type {
  DispatchManualRunResult,
  PublicAuthorization,
  PublicOperations,
} from "../public-operations/index.js";
import { clampWaitSeconds, waitForMcpRun } from "./run-reader.js";
import {
  buildDynamicTriggerToolDefinition,
  GetRunArgsSchema,
  listCallableManualTriggers,
  ListTriggersArgsSchema,
  RunTriggerArgsSchema,
  STATIC_PUBLIC_MCP_TOOLS,
  type CallableManualTrigger,
} from "./tools.js";

const DEFAULT_DYNAMIC_WAIT_SECONDS = 20;
const MAX_RECURSION_DEPTH = 2;

export interface PublicMcp {
  handle(request: Request): Promise<Response>;
}

export function createPublicMcp(
  composition: PublicApiComposition,
  operations: PublicOperations | null,
  database: Database | null,
): PublicMcp {
  return {
    async handle(request) {
      if (composition.status === "unavailable" || operations === null || database === null) {
        return Response.json(
          { error: "infrastructure_unavailable", message: "Paseo Hub MCP is unavailable." },
          { status: 503 },
        );
      }
      const depth = readRecursionDepth(request);
      if (depth > MAX_RECURSION_DEPTH) {
        return Response.json(
          {
            error: "recursion_limit_exceeded",
            message: "MCP trigger recursion depth limit exceeded.",
          },
          { status: 422 },
        );
      }
      const access = await authenticateMcpRequest(composition.authenticator, request);
      if (access === "unauthorized") {
        return Response.json(
          { error: "unauthorized", message: "A valid Paseo Hub Bearer API key is required." },
          {
            status: 401,
            headers: { "www-authenticate": 'Bearer realm="paseo-hub"' },
          },
        );
      }
      if (access === "forbidden") {
        return Response.json(
          {
            error: "forbidden",
            message:
              "This credential needs runs:dispatch or projects:read to access Paseo Hub MCP.",
          },
          { status: 403 },
        );
      }

      return servePublicMcp(request, access.organizationId, () =>
        createOrganizationMcpServer({
          authorization: access,
          operations,
          database,
          signal: request.signal,
        }),
      );
    },
  };
}

async function authenticateMcpRequest(
  authenticator: OperationAuthenticator,
  request: Request,
): Promise<PublicAuthorization | "unauthorized" | "forbidden"> {
  const result =
    authenticator.authenticate !== undefined
      ? await authenticator.authenticate(request)
      : await authenticator.authorize(request, "projects:read");
  if (result.status === "unauthorized") return "unauthorized";
  if (result.status === "forbidden") return "forbidden";
  const hasAnyMcpScope =
    hasScope(result.access, "runs:dispatch") || hasScope(result.access, "projects:read");
  return hasAnyMcpScope ? result.access : "forbidden";
}

function hasScope(authorization: PublicAuthorization, scope: ApiKeyScope): boolean {
  return authorization.scopes.includes(scope);
}

function readRecursionDepth(request: Request): number {
  const raw = request.headers.get("x-paseo-mcp-depth");
  if (raw === null) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

async function servePublicMcp(
  request: Request,
  organizationId: string,
  createServer: () => Server,
): Promise<Response> {
  const handler = createMcpHandler(createServer, { legacy: "stateless" });
  let lifecycleRegistered = false;
  const closeHandler = () => {
    void handler.close().catch((error: unknown) => {
      reportFailure(error, {
        operation: "public_mcp.close",
        component: "public-mcp",
        organizationId,
      });
    });
  };
  try {
    const response = await handler.fetch(request);
    lifecycleRegistered = true;
    return registerResponseLifecycle(response, {
      onFinish: closeHandler,
      onAbort: closeHandler,
    });
  } finally {
    if (!lifecycleRegistered) closeHandler();
  }
}

function createOrganizationMcpServer(context: {
  authorization: PublicAuthorization;
  operations: PublicOperations;
  database: Database;
  signal: AbortSignal;
}): Server {
  const server = new Server(
    { name: "paseo-hub", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler("tools/list", async () => {
    const canDispatch = hasScope(context.authorization, "runs:dispatch");
    const canRead = hasScope(context.authorization, "projects:read");
    const tools = STATIC_PUBLIC_MCP_TOOLS.filter((tool) => {
      if (tool.name === "paseo_run_trigger") return canDispatch;
      if (tool.name === "paseo_get_run") return canRead;
      return true;
    });
    if (!canDispatch) return { tools };
    const triggers = await listCallableManualTriggers(context.operations, context.authorization);
    const dynamicTools = triggers
      .filter((trigger) => trigger.exposedAsTool)
      .map(buildDynamicTriggerToolDefinition);
    return { tools: [...tools, ...dynamicTools] };
  });

  server.setRequestHandler("tools/call", async (call) => {
    const name = call.params.name;
    const args = isRecord(call.params.arguments) ? call.params.arguments : {};
    try {
      if (name === "paseo_list_triggers") {
        return await handleListTriggers(context, args);
      }
      if (name === "paseo_run_trigger") {
        return await handleRunTrigger(context, args);
      }
      if (name === "paseo_get_run") {
        return await handleGetRun(context, args);
      }
      return await handleDynamicTriggerCall(context, name, args);
    } catch (error) {
      reportFailure(error, {
        operation: `public_mcp.tool.${name}`,
        component: "public-mcp",
        organizationId: context.authorization.organizationId,
      });
      return toolFailure(
        error instanceof Error ? error.message : "Paseo Hub MCP tool execution failed.",
      );
    }
  });

  return server;
}

async function handleListTriggers(
  context: { authorization: PublicAuthorization; operations: PublicOperations },
  rawArgs: Record<string, unknown>,
) {
  const parsed = ListTriggersArgsSchema.safeParse(rawArgs);
  if (!parsed.success) return toolFailure("Invalid arguments for paseo_list_triggers.");
  const triggers = await listCallableManualTriggers(context.operations, context.authorization);
  const query = parsed.data.query?.toLowerCase();
  const filtered =
    query === undefined
      ? triggers
      : triggers.filter(
          (trigger) =>
            trigger.name.toLowerCase().includes(query) ||
            trigger.description.toLowerCase().includes(query) ||
            trigger.toolName.toLowerCase().includes(query),
        );
  return toolJson({
    triggers: filtered.map(summarizeCallableTrigger),
  });
}

function summarizeCallableTrigger(trigger: CallableManualTrigger) {
  const summary: Record<string, unknown> = {
    name: trigger.name,
    description: trigger.description,
    exposedAsTool: trigger.exposedAsTool,
    daemon: trigger.daemon,
    cwd: trigger.cwd,
    inputs: trigger.inputs,
  };
  if (trigger.exposedAsTool) summary["toolName"] = trigger.toolName;
  if (trigger.outputSchema !== undefined) summary["outputSchema"] = trigger.outputSchema;
  return summary;
}

async function handleRunTrigger(
  context: {
    authorization: PublicAuthorization;
    operations: PublicOperations;
    database: Database;
    signal: AbortSignal;
  },
  rawArgs: Record<string, unknown>,
) {
  if (!hasScope(context.authorization, "runs:dispatch")) {
    return toolFailure("This API key lacks the runs:dispatch scope.");
  }
  const parsed = RunTriggerArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return toolFailure(`Invalid arguments: ${parsed.error.issues[0]?.message ?? "check schema"}`);
  }
  const deliveryKey = parsed.data.delivery_key ?? randomUUID();
  const projectSlug = await resolveProjectSlug(
    context.operations,
    context.authorization,
    parsed.data.project_slug,
  );
  const waitSeconds = clampWaitSeconds(parsed.data.wait_seconds, 0);
  return dispatchAndMaybeWait(context, {
    projectSlug,
    trigger: parsed.data.trigger,
    input: parsed.data.input ?? "",
    deliveryKey,
    waitSeconds,
  });
}

async function handleGetRun(
  context: {
    authorization: PublicAuthorization;
    database: Database;
    signal: AbortSignal;
  },
  rawArgs: Record<string, unknown>,
) {
  if (!hasScope(context.authorization, "projects:read")) {
    return toolFailure("This API key lacks the projects:read scope.");
  }
  const parsed = GetRunArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return toolFailure("Provide a valid trigger_run_id UUID.");
  }
  const run = await waitForMcpRun(
    context.database,
    context.authorization.organizationId,
    parsed.data.trigger_run_id,
    clampWaitSeconds(parsed.data.wait_seconds, 0),
    context.signal,
  );
  if (run === undefined) {
    return toolFailure("No trigger run with that trigger_run_id exists in this organization.");
  }
  return toolJson(run);
}

async function handleDynamicTriggerCall(
  context: {
    authorization: PublicAuthorization;
    operations: PublicOperations;
    database: Database;
    signal: AbortSignal;
  },
  toolName: string,
  rawArgs: Record<string, unknown>,
) {
  if (!hasScope(context.authorization, "runs:dispatch")) {
    return toolFailure("This API key lacks the runs:dispatch scope.");
  }
  const triggers = await listCallableManualTriggers(context.operations, context.authorization);
  const trigger = triggers.find(
    (candidate) => candidate.exposedAsTool && candidate.toolName === toolName,
  );
  if (trigger === undefined) {
    return toolFailure(`Unknown MCP tool: ${toolName}`);
  }
  const extracted = extractDynamicCallArgs(trigger, rawArgs);
  if (!extracted.ok) return toolFailure(extracted.message);

  const projectSlug = await resolveProjectSlug(context.operations, context.authorization);
  return dispatchAndMaybeWait(context, {
    projectSlug,
    trigger: trigger.name,
    input: extracted.input,
    deliveryKey: extracted.deliveryKey,
    waitSeconds: extracted.waitSeconds,
  });
}

function extractDynamicCallArgs(
  trigger: CallableManualTrigger,
  rawArgs: Record<string, unknown>,
):
  | { ok: true; input: unknown; deliveryKey: string; waitSeconds: number }
  | { ok: false; message: string } {
  const { _delivery_key: rawKey, _wait_seconds: rawWait, ...rest } = rawArgs;
  if (rawKey !== undefined && (typeof rawKey !== "string" || rawKey.trim().length === 0)) {
    return { ok: false, message: "_delivery_key must be a non-empty string." };
  }
  if (rawWait !== undefined && (typeof rawWait !== "number" || !Number.isFinite(rawWait))) {
    return { ok: false, message: "_wait_seconds must be a number." };
  }
  const deliveryKey = typeof rawKey === "string" ? rawKey.trim() : randomUUID();
  const waitSeconds = clampWaitSeconds(
    typeof rawWait === "number" ? rawWait : undefined,
    DEFAULT_DYNAMIC_WAIT_SECONDS,
  );
  const hasDeclaredInputs = Object.keys(trigger.inputs).length > 0;
  const input = hasDeclaredInputs ? rest : (rest["input"] ?? "");
  return { ok: true, input, deliveryKey, waitSeconds };
}

async function dispatchAndMaybeWait(
  context: {
    authorization: PublicAuthorization;
    operations: PublicOperations;
    database: Database;
    signal: AbortSignal;
  },
  input: {
    projectSlug: string;
    trigger: string;
    input: unknown;
    deliveryKey: string;
    waitSeconds: number;
  },
) {
  const actor = `mcp:${context.authorization.credentialId}`;
  const dispatched = await context.operations.dispatchManualRun(context.authorization, {
    projectSlug: input.projectSlug,
    trigger: input.trigger,
    actor,
    deliveryKey: input.deliveryKey,
    input: input.input,
  });
  if (dispatched.status !== "dispatched") {
    return toolFailure(formatDispatchFailure(dispatched));
  }
  if (input.waitSeconds > 0) {
    const waited = await waitForMcpRun(
      context.database,
      context.authorization.organizationId,
      dispatched.triggerRunId,
      input.waitSeconds,
      context.signal,
    );
    if (waited !== undefined) {
      return toolJson({
        deliveryKey: dispatched.deliveryKey,
        ...waited,
        ...(waited.completed
          ? {}
          : {
              hint: "Run is still in progress. Call paseo_get_run with this triggerRunId and wait_seconds to retrieve the final output.",
            }),
      });
    }
  }
  return toolJson({
    deliveryKey: dispatched.deliveryKey,
    triggerRunId: dispatched.triggerRunId,
    configuredTriggerName: dispatched.configuredTriggerName,
    status: dispatched.workflowStatus,
    completed: dispatched.workflowStatus !== "running",
    ...(dispatched.workflowStatus === "running"
      ? {
          hint: "Run dispatched. Call paseo_get_run with this triggerRunId and wait_seconds to wait for the final output.",
        }
      : {}),
  });
}

async function resolveProjectSlug(
  operations: PublicOperations,
  authorization: PublicAuthorization,
  requested?: string,
): Promise<string> {
  if (requested !== undefined) return requested;
  const projects = await operations.listProjects(authorization);
  if (projects.status === "listed" && projects.projects.length > 0) {
    return projects.projects[0]!.slug;
  }
  return "default";
}

function formatDispatchFailure(
  result: Exclude<DispatchManualRunResult, { status: "dispatched" }>,
): string {
  switch (result.status) {
    case "project_not_found":
      return "Trigger or project not found in this organization.";
    case "daemon_offline":
      return "The target daemon is currently offline. Connect your local daemon and retry.";
    case "configuration_not_found":
    case "trigger_not_found":
      return "No enabled manual.run trigger with that name was found.";
    case "actor_forbidden":
      return "This trigger's audience allowlist does not permit MCP callers.";
    case "invalid_input":
      return result.issues.map((issue) => issue.message).join("; ") || "Invalid trigger input.";
    case "expected_configuration_not_current":
      return "The trigger configuration changed; retry the request.";
    case "dispatch_conflict":
      return "Hub could not resolve this manual run.";
    case "infrastructure_unavailable":
      return "Hub storage or dispatch infrastructure is unavailable.";
    default:
      return "Hub could not dispatch this manual run.";
  }
}

function toolJson(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function toolFailure(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
