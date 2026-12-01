import { z } from "zod";

export const channelIntegrationProviders = ["slack", "discord"] as const;
export type ChannelIntegrationProvider = (typeof channelIntegrationProviders)[number];
export const integrationProviders = ["slack", "discord", "orbit"] as const;
export type IntegrationProvider = (typeof integrationProviders)[number];

export const integrationActions = ["read", "post"] as const;
export type IntegrationAction = (typeof integrationActions)[number];

export const orbitIntegrationActions = ["read", "write", "post_chat"] as const;
export type OrbitIntegrationAction = (typeof orbitIntegrationActions)[number];

export type AnyIntegrationAction = IntegrationAction | OrbitIntegrationAction;

export const slackChannelId = z.string().regex(/^[CG][A-Z0-9]+$/u, "Use a Slack channel ID.");
export const discordId = z.string().regex(/^[1-9][0-9]{0,19}$/u, "Use a quoted Discord ID.");
export const orbitProjectId = z.string().trim().min(1, "Use an Orbit project ID.").max(200);

const connectionSlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, "Use an integration slug.");

function channelGrantSchema(channelId: z.ZodString) {
  return z.strictObject({
    connection: connectionSlugSchema,
    actions: z.array(z.enum(integrationActions)).min(1).max(integrationActions.length),
    channels: z.array(channelId).min(1).max(50),
  });
}

const orbitGrantSchema = z
  .strictObject({
    connection: connectionSlugSchema,
    actions: z.array(z.enum(orbitIntegrationActions)).min(1).max(orbitIntegrationActions.length),
    projects: z.array(orbitProjectId).max(50).optional(),
  })
  .superRefine((grant, context) => {
    const needsProjects = grant.actions.includes("read") || grant.actions.includes("write");
    if (needsProjects && (grant.projects?.length ?? 0) === 0) {
      context.addIssue({
        code: "custom",
        path: ["projects"],
        message: "Select at least one Orbit project for task permissions.",
      });
    }
  });

export const IntegrationToolGrantsSchema = z
  .strictObject({
    slack: channelGrantSchema(slackChannelId).optional(),
    discord: channelGrantSchema(discordId).optional(),
    orbit: orbitGrantSchema.optional(),
  })
  .refine((grants) => integrationProviders.some((provider) => grants[provider] !== undefined), {
    message: "Select at least one integration.",
  });

export type IntegrationToolGrants = z.infer<typeof IntegrationToolGrantsSchema>;
export type ChannelIntegrationToolGrant = NonNullable<IntegrationToolGrants["slack"]>;
export type OrbitIntegrationToolGrant = NonNullable<IntegrationToolGrants["orbit"]>;
export type IntegrationToolGrantFor<P extends IntegrationProvider> = NonNullable<
  IntegrationToolGrants[P]
>;
export type IntegrationToolGrant = NonNullable<IntegrationToolGrants[IntegrationProvider]>;

export function normalizeIntegrationToolGrants(
  grants: IntegrationToolGrants,
): IntegrationToolGrants {
  const normalized: IntegrationToolGrants = {};
  for (const provider of channelIntegrationProviders) {
    const grant = grants[provider];
    if (grant === undefined) continue;
    normalized[provider] = {
      connection: grant.connection,
      actions: integrationActions.filter((action) => grant.actions.includes(action)),
      channels: [...new Set(grant.channels)].toSorted(),
    };
  }
  if (grants.orbit !== undefined) {
    const projects = [...new Set(grants.orbit.projects ?? [])].toSorted();
    normalized.orbit = {
      connection: grants.orbit.connection,
      actions: orbitIntegrationActions.filter((action) => grants.orbit!.actions.includes(action)),
      ...(projects.length === 0 ? {} : { projects }),
    };
  }
  return normalized;
}

export const CompiledIntegrationToolGrantsSchema = IntegrationToolGrantsSchema.transform(
  normalizeIntegrationToolGrants,
);
