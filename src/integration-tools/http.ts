import { z } from "zod";
import type { Database, OrganizationConnectionUsage } from "../db/types.js";
import type {
  ChannelIntegrationToolGrant,
  IntegrationProvider,
  IntegrationToolGrantFor,
  OrbitIntegrationToolGrant,
} from "./grants.js";

export class IntegrationToolError extends Error {}

export class IntegrationHttpError extends IntegrationToolError {
  constructor(
    readonly status: number,
    readonly code?: number,
  ) {
    super(
      `The provider rejected the request (HTTP ${status}). Check the connection and bot permissions.`,
    );
  }
}

export interface IntegrationToolCall<P extends IntegrationProvider = IntegrationProvider> {
  name: string;
  organizationId: string;
  grant: IntegrationToolGrantFor<P>;
  args: Record<string, unknown>;
}

export type IntegrationToolHandler<P extends IntegrationProvider = IntegrationProvider> = (
  call: IntegrationToolCall<P>,
) => Promise<unknown>;

export async function ownedConnection<P extends IntegrationProvider>(
  database: Database,
  provider: P,
  appId: string,
  organizationId: string,
  slug: string,
): Promise<NonNullable<OrganizationConnectionUsage[P]>[number]> {
  const connections = await database.organizationConnectionUsage(organizationId);
  const list = (connections[provider] ?? []) as NonNullable<OrganizationConnectionUsage[P]>;
  const connection = list.find(
    (candidate) =>
      candidate.organizationId === organizationId &&
      candidate.slug === slug &&
      candidate.providerApplicationId === appId,
  );
  if (connection === undefined)
    throw new IntegrationToolError(
      "The integration connection is unavailable in this organization.",
    );
  return connection;
}

export function requireChannel(grant: ChannelIntegrationToolGrant, id: string) {
  if (!grant.channels.includes(id))
    throw new IntegrationToolError("The channel or thread is outside this execution's grant.");
}

export function requireOrbitProject(grant: OrbitIntegrationToolGrant, projectId: string) {
  if (!(grant.projects ?? []).includes(projectId))
    throw new IntegrationToolError("The Orbit project is outside this execution's grant.");
}

export function providerHttp(base: string, authorization: string, request: typeof fetch) {
  return async <T>(path: string, schema: z.ZodType<T>, body?: object): Promise<T> => {
    const response = await request(base + path, {
      headers: {
        authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new IntegrationHttpError(response.status);
    }
    return schema.parse(await response.json());
  };
}
