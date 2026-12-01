import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { respondError, respondOk, type Result } from "../contract/respond.js";
import { respondWithFailure } from "../failures/index.js";
import { getApplication } from "../server/runtime.js";
import type { TriggerDashboard } from "./dashboard.js";
import type { DiscordChannelSummary } from "../providers/discord/client.js";
import type { OrbitProjectOptions, OrbitWorkspaceOptions } from "../providers/orbit/client.js";

const scopeSchema = z.object({ organizationSlug: z.string().trim().min(1).max(100) });
const saveSchema = scopeSchema.extend({
  triggerId: z.string().uuid().optional(),
  yaml: z.string().min(1),
});

export const triggerSnapshot = createServerFn({ method: "GET" })
  .validator(scopeSchema)
  .handler(async ({ data }): Promise<Result<TriggerSnapshot>> => {
    try {
      const dashboard = (await getApplication()).triggerDashboard;
      if (dashboard == null) throw new Error("trigger dashboard unavailable");
      return respondOk(await dashboard.snapshot(getRequest(), data.organizationSlug));
    } catch (error) {
      return respondWithFailure(error, triggerContext("trigger.list", data.organizationSlug), {
        fallback: "Hub couldn't load this organization's triggers. Reload the page.",
      });
    }
  });

export const saveTrigger = createServerFn({ method: "POST" })
  .validator(saveSchema)
  .handler(async ({ data }): Promise<Result<SavedTrigger>> => {
    try {
      const dashboard = (await getApplication()).triggerDashboard;
      if (dashboard == null) throw new Error("trigger dashboard unavailable");
      const { trigger, initialWebhookSecret } = await dashboard.save(
        getRequest(),
        data.organizationSlug,
        {
          ...(data.triggerId === undefined ? {} : { triggerId: data.triggerId }),
          yaml: data.yaml,
        },
      );
      if (initialWebhookSecret === undefined) {
        return respondOk({ state: "complete", triggerId: trigger.id });
      }
      setResponseHeader("cache-control", "no-store");
      return respondOk({ state: "complete", triggerId: trigger.id, initialWebhookSecret });
    } catch (error) {
      return respondWithFailure(error, triggerContext("trigger.save", data.organizationSlug), {
        fallback: error instanceof Error ? error.message : "Hub couldn't save this trigger.",
        forbidden: "You don't have permission to manage triggers.",
        validation: error instanceof Error ? error.message : "This trigger is invalid.",
        conflict: "A trigger with this name already exists.",
      });
    }
  });

const connectionCatalogSchema = scopeSchema.extend({
  connectionSlug: z.string().trim().min(1).max(100),
});

export const discordChannels = createServerFn({ method: "GET" })
  .validator(connectionCatalogSchema)
  .handler(async ({ data }): Promise<Result<DiscordChannelSummary[]>> => {
    try {
      const catalog = (await getApplication()).discordChannelCatalog;
      if (catalog == null) throw new Error("discord channel catalog unavailable");
      return respondOk(
        await catalog.read(getRequest(), {
          organizationSlug: data.organizationSlug,
          connectionSlug: data.connectionSlug,
        }),
      );
    } catch (error) {
      return respondWithFailure(
        error,
        triggerContext("trigger.discord_channels", data.organizationSlug),
        {
          fallback:
            "Hub couldn't load this Discord server's channels. Check the bot can see the server and retry.",
        },
      );
    }
  });

export const orbitWorkspaceOptions = createServerFn({ method: "GET" })
  .validator(connectionCatalogSchema)
  .handler(async ({ data }): Promise<Result<OrbitWorkspaceOptions>> => {
    try {
      const catalog = (await getApplication()).orbitCatalog;
      if (catalog == null) throw new Error("orbit catalog unavailable");
      return respondOk(
        await catalog.readWorkspace(getRequest(), {
          organizationSlug: data.organizationSlug,
          connectionSlug: data.connectionSlug,
        }),
      );
    } catch (error) {
      return respondWithFailure(
        error,
        triggerContext("trigger.orbit_workspace_options", data.organizationSlug),
        {
          fallback:
            "Hub couldn't load this Orbit workspace's projects and members. Check the API token has tasks:read and retry.",
        },
      );
    }
  });

const orbitProjectCatalogSchema = connectionCatalogSchema.extend({
  projectId: z.string().trim().min(1).max(200),
});

export const orbitProjectOptions = createServerFn({ method: "GET" })
  .validator(orbitProjectCatalogSchema)
  .handler(async ({ data }): Promise<Result<OrbitProjectOptions>> => {
    try {
      const catalog = (await getApplication()).orbitCatalog;
      if (catalog == null) throw new Error("orbit catalog unavailable");
      return respondOk(
        await catalog.readProject(getRequest(), {
          organizationSlug: data.organizationSlug,
          connectionSlug: data.connectionSlug,
          projectId: data.projectId,
        }),
      );
    } catch (error) {
      return respondWithFailure(
        error,
        triggerContext("trigger.orbit_project_options", data.organizationSlug),
        {
          fallback:
            "Hub couldn't load this Orbit project's statuses and labels. Check the API token can access this project and retry.",
        },
      );
    }
  });

export const rotateWebhookSecret = createServerFn({ method: "POST" })
  .validator(
    scopeSchema.extend({ triggerId: z.string().uuid(), action: z.enum(["create", "rotate"]) }),
  )
  .handler(async ({ data }): Promise<Result<{ endpointId: string; secret: string }>> => {
    setResponseHeader("cache-control", "no-store");
    try {
      const dashboard = (await getApplication()).triggerDashboard;
      if (dashboard == null) throw new Error("trigger dashboard unavailable");
      const result = await dashboard.rotateWebhookSecret(
        getRequest(),
        data.organizationSlug,
        data.triggerId,
        data.action,
      );
      if (result === undefined && data.action === "create") {
        return respondError({
          message: "The webhook changed. Check its secret status and try again.",
        });
      }
      if (result === undefined) throw new Error("Webhook trigger not found.");
      return respondOk(result);
    } catch (error) {
      return respondWithFailure(error, triggerContext("webhook.rotate", data.organizationSlug), {
        fallback: "Hub couldn't create a new webhook secret.",
        forbidden: "You don't have permission to manage triggers.",
      });
    }
  });

export type TriggerSnapshot = Awaited<ReturnType<TriggerDashboard["snapshot"]>>;

export interface SavedTrigger {
  state: "complete";
  triggerId: string;
  /** Present when the save created a webhook endpoint. Shown once, never stored in plaintext. */
  initialWebhookSecret?: string;
}

function triggerContext(operation: string, organizationSlug: string) {
  return { operation, component: "triggers", organizationSlug } as const;
}
