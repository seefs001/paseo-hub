import type { IntegrationToolHandlers } from "../integration-tools/index.js";
import type { ProjectConfigurationStore } from "../configuration/store.js";
import type { ConnectionResolutionContext, ConnectionResolver } from "../config/connections.js";
import type { OrganizationConnectionUsage } from "../db/types.js";
import type { OutputExecutor, OutputToolDefinition } from "../execution-capabilities/outputs.js";
import type { TriggerProvider, TriggerSource } from "../triggers/index.js";
import type {
  AttachmentCapabilityRegistry,
  AttachmentProvider,
  AttachmentResolver,
} from "../attachments/capabilities.js";
import type { SlackDeliveryStatus } from "../triggers/slack/source/index.js";
import type { DiscordChannelSummary } from "./discord/client.js";
import type { OrbitProjectOptions, OrbitWorkspaceOptions } from "./orbit/client.js";

export interface TriggerProviderResources {
  configurationStoreForProject: (projectId: string) => ProjectConfigurationStore;
  connectionsForProject: (projectId: string) => ConnectionResolver;
  attachments?: AttachmentCapabilityRegistry;
}

export type TriggerProviderFactory = (
  resources: TriggerProviderResources,
) => TriggerProvider | undefined;

export interface ProviderIntegrationRegistration {
  resolve(
    projectId: string,
    connectionSlug: string,
    value: string,
    context?: ConnectionResolutionContext,
  ): Promise<string>;
  githubAuthority?: GitHubAuthorityRegistration;
}

export interface GitHubAuthorityRegistration {
  mint(input: {
    projectId: string;
    connectionSlug: string;
    repositories: readonly string[];
    permissions: Readonly<Record<string, "read" | "write" | "admin">>;
  }): Promise<{
    token: string;
    expiresAt: number;
    botUserId: number;
    botLogin: string;
  }>;
  revoke(token: string): Promise<void>;
}

export interface ProviderConnectionRegistration {
  name: string;
  status(connections: OrganizationConnectionUsage): unknown;
  actions: Readonly<Record<string, (request: Request) => Promise<Response>>>;
}

export interface ProviderOutputRegistration {
  type: string;
  tool: OutputToolDefinition;
  available?: (outputContext: unknown) => boolean;
  /** The provider can attach choice buttons to this output. */
  choices?: boolean;
  execute: OutputExecutor;
}

export interface ProviderRequestRegistration {
  name: string;
  handle(request: Request): Promise<Response>;
}

export interface ProviderAttachmentRegistration {
  provider: AttachmentProvider;
  resolve: AttachmentResolver;
}

export interface OrbitCatalogProvider {
  workspaceOptions(workspaceId: string): Promise<OrbitWorkspaceOptions>;
  projectOptions(workspaceId: string, projectId: string): Promise<OrbitProjectOptions>;
}

export interface ProviderRegistration {
  configurationSnapshot?: { version: number; callbackOrigin: string };
  connection: ProviderConnectionRegistration;
  integration?: ProviderIntegrationRegistration;
  triggerProviders: readonly TriggerProviderFactory[];
  sources: readonly TriggerSource[];
  outputs: readonly ProviderOutputRegistration[];
  integrationTools?: IntegrationToolHandlers;
  requests: readonly ProviderRequestRegistration[];
  attachment?: ProviderAttachmentRegistration;
  slackDelivery?: { status(): SlackDeliveryStatus; retry(): Promise<void> };
  /** Lists a connected Discord server's channels, for the trigger form's channel picker. */
  discordChannels?: (guildId: string) => Promise<DiscordChannelSummary[]>;
  /** Lists a connected Orbit workspace's projects, members, statuses, and labels for the trigger form. */
  orbitCatalog?: OrbitCatalogProvider;
}
