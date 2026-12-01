import type { AuthServer } from "../../auth/server.js";
import { ProductRequestError } from "../../auth/organization-access.js";
import { connectionReturnUrl } from "../../connections/result-contract.js";
import {
  connectionAccess,
  manageConnectionAccess,
  requiredConnectionId,
} from "../../connections/shared.js";
import {
  createConversationChoices,
  type ConversationChoices,
} from "../../conversation-choices/index.js";
import {
  ConnectionAccessDeniedError,
  ConnectionConflictError,
  DatabaseUnavailableError,
} from "../../db/errors.js";
import type { Database, OrbitConnectionRecord } from "../../db/types.js";
import {
  outputContextProvider,
  replyWithFilesOutputTool,
} from "../../execution-capabilities/outputs.js";
import { reportFailure, type FailureKind } from "../../failures/index.js";
import { createOrbitIntegrationTools } from "../../integration-tools/index.js";
import { createOrbitTriggerProvider } from "../../triggers/orbit/provider.js";
import { createOrbitReplyExecutor } from "../../triggers/orbit/reply.js";
import {
  createOrbitChatWebhookSource,
  createOrbitTaskWebhookSource,
  type OrbitEventAcceptInput,
  type OrbitWebhookEndpoint,
} from "../../triggers/orbit/webhook.js";
import type { ProviderConnectionRegistration, ProviderRegistration } from "../registration.js";
import {
  OrbitCredentialError,
  createOrbitApiClient,
  orbitConnectionRequiresReauthorization,
  parseOrbitBaseUrl,
  parseOrbitChatWebhookUrl,
  verifyOrbitCredentials,
  type OrbitApiClient,
} from "./client.js";

export interface OrbitRegistrationConfiguration {
  baseUrl: string;
  apiToken: string;
  webhookSecret: string;
  chatWebhookUrl?: string | undefined;
  chatSigningSecret?: string | undefined;
}

export interface CreateOrbitRegistrationOptions {
  database: Database | null;
  auth: AuthServer | null;
  applicationBaseUrl: string;
  publicBaseUrl?: string;
  configuration?: OrbitRegistrationConfiguration | null;
  providerApplicationId?: string;
  apiClient?: OrbitApiClient;
  choices?: ConversationChoices;
  fetch?: typeof fetch;
  configurationVersion?: number;
}

interface OrbitConnectionOptions {
  database: Database;
  auth: AuthServer;
  publicBaseUrl: string;
  providerApplicationId: string;
  configuration: OrbitRegistrationConfiguration | undefined;
  fetch: typeof fetch | undefined;
}

export function createOrbitRegistration(
  options: CreateOrbitRegistrationOptions,
): ProviderRegistration {
  const configuration = options.configuration ?? null;
  if (configuration === null || options.publicBaseUrl === undefined) {
    return emptyOrbitRegistration(options);
  }
  const database = options.database;
  const publicBaseUrl = options.publicBaseUrl;
  const providerApplicationId =
    options.providerApplicationId ??
    parseOrbitBaseUrl(configuration.baseUrl) ??
    configuration.baseUrl;
  const accept = buildOrbitAccept(database, providerApplicationId, options.configurationVersion);
  const api = buildOrbitApiClient(database, options);
  const choices =
    database === null ? undefined : (options.choices ?? createConversationChoices({ database }));
  const taskWebhook = createOrbitTaskWebhookSource({
    signingSecret: configuration.webhookSecret,
    accept,
    ...(database === null
      ? {}
      : { connectionForWorkspace: (workspaceId) => database.findOrbitConnection(workspaceId) }),
  });
  const chatWebhook = buildOrbitChatWebhook(configuration, choices, api, accept);
  const requests = buildOrbitRequests(taskWebhook, chatWebhook);
  const sources = chatWebhook === undefined ? [taskWebhook] : [taskWebhook, chatWebhook];

  if (database === null) {
    return {
      connection: orbitConnectionStatus(true),
      triggerProviders: [],
      sources,
      outputs: [],
      requests,
    };
  }

  return {
    configurationSnapshot: {
      version: options.configurationVersion ?? 0,
      callbackOrigin: publicBaseUrl,
    },
    connection: buildOrbitConnectionRegistration(
      database,
      options.auth,
      publicBaseUrl,
      providerApplicationId,
      configuration,
      options.fetch,
    ),
    triggerProviders: [
      ({ configurationStoreForProject }) =>
        createOrbitTriggerProvider({
          configurationStoreForProject,
          ...(api === undefined ? {} : { client: api }),
          hasConversation: async (projectId, conversationKey) =>
            (await database.findAgentSessionByKey(projectId, conversationKey)) !== undefined,
        }),
    ],
    sources,
    outputs: buildOrbitOutputs(api, choices),
    integrationTools: {
      orbit: createOrbitIntegrationTools(database, providerApplicationId, options.fetch),
    },
    requests,
    ...(api === undefined
      ? {}
      : {
          orbitCatalog: {
            workspaceOptions: async (workspaceId: string) => {
              const [projects, members] = await Promise.all([
                api.listProjects({ workspaceId }),
                api.listMembers({ workspaceId }),
              ]);
              return { projects, members };
            },
            projectOptions: async (workspaceId: string, projectId: string) => {
              const [statuses, labels] = await Promise.all([
                api.listProjectStatuses({ workspaceId, projectId }),
                api.listProjectLabels({ workspaceId, projectId }),
              ]);
              return { statuses, labels };
            },
          },
        }),
  };
}

function buildOrbitAccept(
  database: Database | null,
  providerApplicationId: string,
  configurationVersion: number | undefined,
): (input: OrbitEventAcceptInput) => ReturnType<Database["acceptOrbitEvent"]> {
  if (database === null) return () => Promise.reject(new DatabaseUnavailableError());
  const version = configurationVersion ?? 0;
  return (input) =>
    database.acceptOrbitEvent({
      ...input,
      providerApplicationId,
      providerConfigurationVersion: version,
    });
}

function buildOrbitApiClient(
  database: Database | null,
  options: Pick<CreateOrbitRegistrationOptions, "apiClient" | "fetch">,
): OrbitApiClient | undefined {
  if (database === null) return undefined;
  return (
    options.apiClient ??
    createOrbitApiClient({
      connectionForWorkspace: (workspaceId) => database.findOrbitConnection(workspaceId),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    })
  );
}

function buildOrbitChatWebhook(
  configuration: OrbitRegistrationConfiguration,
  choices: ConversationChoices | undefined,
  api: OrbitApiClient | undefined,
  accept: (input: OrbitEventAcceptInput) => ReturnType<Database["acceptOrbitEvent"]>,
): OrbitWebhookEndpoint | undefined {
  if (
    configuration.chatWebhookUrl === undefined ||
    configuration.chatSigningSecret === undefined ||
    configuration.chatSigningSecret.length === 0 ||
    choices === undefined
  ) {
    return undefined;
  }
  const parsed = parseOrbitChatWebhookUrl(configuration.chatWebhookUrl);
  if (parsed === undefined) return undefined;
  return createOrbitChatWebhookSource({
    chatWebhookId: parsed.webhookId,
    chatSigningSecret: configuration.chatSigningSecret,
    choices,
    ...(api === undefined ? {} : { api }),
    accept,
  });
}

function buildOrbitRequests(
  taskWebhook: OrbitWebhookEndpoint,
  chatWebhook: OrbitWebhookEndpoint | undefined,
): ProviderRegistration["requests"] {
  return [
    { name: "orbit.events", handle: (request) => taskWebhook.handle(request) },
    {
      name: "orbit.chat",
      handle: (request) =>
        chatWebhook === undefined
          ? Promise.resolve(new Response("Not Found", { status: 404 }))
          : chatWebhook.handle(request),
    },
  ];
}

function buildOrbitOutputs(
  api: OrbitApiClient | undefined,
  choices: ConversationChoices | undefined,
): ProviderRegistration["outputs"] {
  if (api === undefined) return [];
  return [
    {
      type: "orbit.reply",
      tool: replyWithFilesOutputTool,
      available: outputContextProvider("orbit"),
      choices: true,
      execute: createOrbitReplyExecutor({
        client: api,
        ...(choices === undefined ? {} : { choices }),
      }),
    },
  ];
}

function buildOrbitConnectionRegistration(
  database: Database,
  auth: AuthServer | null,
  publicBaseUrl: string,
  providerApplicationId: string,
  configuration: OrbitRegistrationConfiguration,
  fetchFn: typeof fetch | undefined,
): ProviderConnectionRegistration {
  if (auth === null) return orbitConnectionStatus(true);
  return createOrbitConnection({
    database,
    auth,
    publicBaseUrl,
    providerApplicationId,
    configuration,
    fetch: fetchFn,
  });
}

function emptyOrbitRegistration(
  options: Pick<CreateOrbitRegistrationOptions, "database" | "auth" | "applicationBaseUrl">,
): ProviderRegistration {
  const connection =
    options.database === null || options.auth === null
      ? orbitConnectionStatus(false)
      : createOrbitConnection({
          database: options.database,
          auth: options.auth,
          publicBaseUrl: options.applicationBaseUrl,
          providerApplicationId: "unconfigured",
          configuration: undefined,
          fetch: undefined,
        });
  return { connection, triggerProviders: [], sources: [], outputs: [], requests: [] };
}

function orbitConnectionStatus(configured: boolean): ProviderConnectionRegistration {
  return {
    name: "orbit",
    status: (connections) => orbitStatus(configured, connections.orbit ?? []),
    actions: {},
  };
}

function createOrbitConnection(options: OrbitConnectionOptions): ProviderConnectionRegistration {
  const start = async (request: Request): Promise<Response> => {
    const rejected = options.auth.rejectCookieMutation(request);
    if (rejected !== undefined) return rejected;
    try {
      const access = await manageConnectionAccess(options.auth, options.database, request);
      if (options.configuration === undefined) {
        return Response.json({ error: "provider_not_configured" }, { status: 409 });
      }
      const configuration = options.configuration;
      const verified = await verifyOrbitCredentials(
        {
          baseUrl: configuration.baseUrl,
          apiToken: configuration.apiToken,
          ...(configuration.chatWebhookUrl === undefined
            ? {}
            : { chatWebhookUrl: configuration.chatWebhookUrl }),
        },
        options.fetch === undefined ? {} : { fetch: options.fetch },
      );
      await options.database.bindOrbitConnection({
        organizationId: access.tenant.organization.id,
        userId: access.account.account.id,
        providerApplicationId: options.providerApplicationId,
        workspaceId: verified.workspaceId,
        workspaceName: verified.workspaceName,
        baseUrl: verified.baseUrl,
        apiToken: configuration.apiToken,
        apiTokenId: verified.apiTokenId,
        serviceAccountId: verified.serviceAccountId,
        scopes: verified.scopes,
        tokenExpiresAt: verified.tokenExpiresAt,
        chatWebhookId: verified.chatWebhook?.webhookId ?? null,
        chatWebhookSecret: verified.chatWebhook?.secret ?? null,
        chatSigningSecret:
          verified.chatWebhook === null ? null : (configuration.chatSigningSecret ?? null),
      });
      return Response.json({
        url: connectionReturnUrl(options.publicBaseUrl, access.returnRoute, {
          provider: "orbit",
          result: "orbit_connected",
        }).toString(),
      });
    } catch (error) {
      return orbitActionFailure(error, "start", options.configuration);
    }
  };

  const disconnect = async (request: Request): Promise<Response> => {
    const rejected = options.auth.rejectCookieMutation(request);
    if (rejected !== undefined) return rejected;
    try {
      const access = await manageConnectionAccess(options.auth, options.database, request);
      await options.database.disconnectConnection(
        "orbit",
        requiredConnectionId(request),
        connectionAccess(access),
      );
      return Response.json({ disconnected: true });
    } catch (error) {
      return orbitActionFailure(error, "disconnect", options.configuration);
    }
  };

  return {
    name: "orbit",
    status: (connections) =>
      orbitStatus(options.configuration !== undefined, connections.orbit ?? []),
    actions: { start, disconnect },
  };
}

function orbitActionFailure(
  error: unknown,
  action: "start" | "disconnect",
  configuration: OrbitRegistrationConfiguration | undefined,
): Response {
  const accessDenied =
    error instanceof ConnectionAccessDeniedError || error instanceof ProductRequestError;
  const conflict = error instanceof ConnectionConflictError;
  const scrubValues = configuration === undefined ? [] : configurationSecrets(configuration);
  reportFailure(
    error,
    { operation: `connection.${action}`, component: "connections", provider: "orbit" },
    {
      kind: orbitFailureKind(error, accessDenied, conflict),
      ...(scrubValues.length === 0 ? {} : { scrubValues }),
    },
  );
  if (accessDenied) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  if (conflict) {
    return Response.json({ error: "already_connected" }, { status: 409 });
  }
  if (error instanceof OrbitCredentialError) {
    return Response.json({ error: error.code }, { status: orbitCredentialHttpStatus(error.code) });
  }
  return Response.json({ error: "connection_unavailable" }, { status: 503 });
}

function orbitFailureKind(error: unknown, accessDenied: boolean, conflict: boolean): FailureKind {
  if (accessDenied) return "forbidden";
  if (conflict) return "conflict";
  if (error instanceof OrbitCredentialError) {
    if (error.code === "invalidBaseUrl" || error.code === "invalidChatWebhookUrl") {
      return "validation";
    }
    if (error.code === "apiTokenRejected" || error.code === "chatWebhookRejected") {
      return "credentialsRejected";
    }
    if (error.code === "missingScopes") return "permissionMissing";
    if (error.code === "rateLimited") return "rateLimited";
    if (error.code === "timeout") return "timeout";
    if (error.code === "network") return "network";
    return "upstreamUnavailable";
  }
  return "internal";
}

function orbitCredentialHttpStatus(code: OrbitCredentialError["code"]): number {
  if (code === "invalidBaseUrl" || code === "invalidChatWebhookUrl") return 400;
  if (code === "apiTokenRejected" || code === "chatWebhookRejected") return 401;
  if (code === "missingScopes") return 403;
  if (code === "rateLimited") return 429;
  return 503;
}

function configurationSecrets(configuration: OrbitRegistrationConfiguration): string[] {
  return [
    configuration.apiToken,
    configuration.webhookSecret,
    ...(configuration.chatWebhookUrl === undefined ? [] : [configuration.chatWebhookUrl]),
    ...(configuration.chatSigningSecret === undefined ? [] : [configuration.chatSigningSecret]),
  ].filter((value) => value.length > 0);
}

function orbitStatus(configured: boolean, bindings: readonly OrbitConnectionRecord[]) {
  if (!configured) return { status: "notConfigured" as const };
  if (bindings.length === 0) return { status: "disconnected" as const };
  return bindings.some((binding) => orbitConnectionRequiresReauthorization(binding))
    ? { status: "requiresReauthorization" as const }
    : { status: "connected" as const };
}
