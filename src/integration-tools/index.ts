import { integrationTools } from "./contracts.js";
import type { AnyIntegrationAction, IntegrationProvider, IntegrationToolGrants } from "./grants.js";
import { IntegrationToolError, type IntegrationToolHandler } from "./http.js";

export { createDiscordIntegrationTools } from "./discord.js";
export { createOrbitIntegrationTools } from "./orbit.js";
export { createSlackIntegrationTools } from "./slack.js";
export {
  IntegrationToolError,
  type IntegrationToolCall,
  type IntegrationToolHandler,
} from "./http.js";

export type IntegrationToolHandlers = {
  [P in IntegrationProvider]?: IntegrationToolHandler<P>;
};

function grantsAction(
  grants: IntegrationToolGrants | undefined,
  provider: IntegrationProvider,
  action: AnyIntegrationAction,
): boolean {
  const actions: readonly string[] | undefined = grants?.[provider]?.actions;
  return actions?.includes(action) === true;
}

function grantedTools(grants: IntegrationToolGrants | undefined) {
  return integrationTools.filter(({ provider, action }) => grantsAction(grants, provider, action));
}

export function integrationToolDefinitions(grants: IntegrationToolGrants | undefined) {
  return grantedTools(grants).map(({ definition }) => definition);
}

function dispatchHandler(input: {
  provider: IntegrationProvider;
  name: string;
  organizationId: string;
  grants: IntegrationToolGrants | undefined;
  handlers: IntegrationToolHandlers | undefined;
  args: Record<string, unknown>;
}): Promise<unknown> {
  if (input.provider === "slack") {
    const handler = input.handlers?.slack;
    const grant = input.grants?.slack;
    if (handler === undefined || grant === undefined) {
      throw new IntegrationToolError("The integration is unavailable.");
    }
    return handler({
      name: input.name,
      organizationId: input.organizationId,
      grant,
      args: input.args,
    });
  }
  if (input.provider === "discord") {
    const handler = input.handlers?.discord;
    const grant = input.grants?.discord;
    if (handler === undefined || grant === undefined) {
      throw new IntegrationToolError("The integration is unavailable.");
    }
    return handler({
      name: input.name,
      organizationId: input.organizationId,
      grant,
      args: input.args,
    });
  }
  const handler = input.handlers?.orbit;
  const grant = input.grants?.orbit;
  if (handler === undefined || grant === undefined) {
    throw new IntegrationToolError("The integration is unavailable.");
  }
  return handler({
    name: input.name,
    organizationId: input.organizationId,
    grant,
    args: input.args,
  });
}

export async function callIntegrationTool(input: {
  name: string;
  organizationId: string;
  grants: IntegrationToolGrants | undefined;
  handlers?: IntegrationToolHandlers | undefined;
  args: Record<string, unknown>;
}): Promise<{ value: unknown } | undefined> {
  const tool = grantedTools(input.grants).find(({ definition }) => definition.name === input.name);
  if (tool === undefined) return undefined;
  if (
    input.handlers?.[tool.provider] === undefined ||
    input.grants?.[tool.provider] === undefined
  ) {
    throw new IntegrationToolError("The integration is unavailable.");
  }
  if (!tool.schema.safeParse(input.args).success) {
    throw new IntegrationToolError(
      "Invalid arguments for the integration tool. Check its input schema.",
    );
  }
  return {
    value: await dispatchHandler({
      provider: tool.provider,
      name: input.name,
      organizationId: input.organizationId,
      grants: input.grants,
      handlers: input.handlers,
      args: input.args,
    }),
  };
}
