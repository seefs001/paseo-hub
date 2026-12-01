import { z } from "zod";
import type { Database, OrbitConnectionRecord } from "../db/types.js";
import { createOrbitApiClient } from "../providers/orbit/client.js";
import {
  orbitCommentTask,
  orbitCreateTask,
  orbitGetTask,
  orbitListTasks,
  orbitPostChat,
  orbitProjectMetadata,
  orbitUpdateTask,
} from "./contracts.js";
import type { OrbitIntegrationToolGrant } from "./grants.js";
import {
  IntegrationHttpError,
  IntegrationToolError,
  ownedConnection,
  requireOrbitProject,
  type IntegrationToolHandler,
} from "./http.js";

const ORBIT_TOOL_TIMEOUT_MS = 15_000;

const OrbitTaskRecordSchema = z.looseObject({
  id: z.string().min(1),
  project_id: z.string().min(1),
  number: z.number().int().optional(),
  identifier: z.string().min(1).optional(),
  status_id: z.string().min(1).nullable().optional(),
  title: z.string(),
  description: z.string().nullable().optional(),
  priority: z.string().nullable().optional(),
  assignee_ids: z.array(z.string().min(1)).optional(),
  label_ids: z.array(z.string().min(1)).optional(),
  parent_task_id: z.string().min(1).nullable().optional(),
  due_start_at: z.string().nullable().optional(),
  due_at: z.string().nullable().optional(),
  estimate: z.number().nullable().optional(),
  version: z.number().int().optional(),
  url: z.string().optional(),
});

const OrbitTaskListSchema = z.object({
  items: z.array(OrbitTaskRecordSchema),
  next_cursor: z.string().nullable().optional(),
});

const OrbitCreatedCommentSchema = z.object({
  id: z.string().min(1),
});

export function createOrbitIntegrationTools(
  database: Database,
  appId: string,
  request: typeof fetch = fetch,
): IntegrationToolHandler<"orbit"> {
  return async ({ name, organizationId, grant, args }) => {
    const connection = await ownedConnection(
      database,
      "orbit",
      appId,
      organizationId,
      grant.connection,
    );
    const orbit = createScopedOrbit(connection, grant, request);
    switch (name) {
      case "orbit_list_projects":
        return orbit.listProjects();
      case "orbit_list_project_metadata":
        return orbit.listProjectMetadata(orbitProjectMetadata.parse(args));
      case "orbit_list_tasks":
        return orbit.listTasks(orbitListTasks.parse(args));
      case "orbit_get_task":
        return orbit.getTask(orbitGetTask.parse(args));
      case "orbit_create_task":
        return orbit.createTask(orbitCreateTask.parse(args));
      case "orbit_update_task":
        return orbit.updateTask(orbitUpdateTask.parse(args));
      case "orbit_comment_task":
        return orbit.commentTask(orbitCommentTask.parse(args));
      case "orbit_post_chat":
        return orbit.postChat(orbitPostChat.parse(args));
      default:
        throw new IntegrationToolError("Unknown Orbit tool.");
    }
  };
}

function createScopedOrbit(
  connection: OrbitConnectionRecord,
  grant: OrbitIntegrationToolGrant,
  request: typeof fetch,
) {
  const api = createOrbitApiClient({
    connectionForWorkspace: () => Promise.resolve(connection),
    fetch: request,
  });
  const wsPath = `/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}`;

  async function requestJson<T>(
    path: string,
    schema: z.ZodType<T>,
    options: { method?: "GET" | "POST" | "PATCH"; body?: Record<string, unknown> } = {},
  ): Promise<T> {
    const response = await request(new URL(path, connection.baseUrl), {
      method: options.method ?? "GET",
      headers: {
        authorization: `Bearer ${connection.apiToken}`,
        accept: "application/json",
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(ORBIT_TOOL_TIMEOUT_MS),
      redirect: "error",
    });
    if (!response.ok) {
      const detail = await readProblemDetail(response);
      if (response.status === 404) {
        throw new IntegrationToolError(detail ?? "The Orbit resource was not found.");
      }
      if (response.status === 409) {
        throw new IntegrationToolError(
          detail ?? "The Orbit task changed concurrently. Read the task again and retry.",
        );
      }
      if (response.status === 422 || response.status === 400) {
        throw new IntegrationToolError(
          detail ?? "Orbit rejected the request parameters. Check the IDs and field values.",
        );
      }
      throw new IntegrationHttpError(response.status);
    }
    return schema.parse(await response.json());
  }

  async function readScopedTask(taskRef: string) {
    const task = await requestJson(
      `${wsPath}/tasks/${encodeURIComponent(taskRef)}`,
      OrbitTaskRecordSchema,
    );
    requireOrbitProject(grant, task.project_id);
    return task;
  }

  return {
    async listProjects() {
      const allowed = new Set(grant.projects ?? []);
      const [projects, members] = await Promise.all([
        api.listProjects({ workspaceId: connection.workspaceId }),
        api.listMembers({ workspaceId: connection.workspaceId }),
      ]);
      return {
        workspace: { id: connection.workspaceId, name: connection.workspaceName },
        projects: projects.filter((project) => allowed.has(project.id)),
        members,
      };
    },

    async listProjectMetadata(input: z.infer<typeof orbitProjectMetadata>) {
      requireOrbitProject(grant, input.project_id);
      const [statuses, labels, members] = await Promise.all([
        api.listProjectStatuses({
          workspaceId: connection.workspaceId,
          projectId: input.project_id,
        }),
        api.listProjectLabels({
          workspaceId: connection.workspaceId,
          projectId: input.project_id,
        }),
        api.listMembers({ workspaceId: connection.workspaceId }),
      ]);
      return { project_id: input.project_id, statuses, labels, members };
    },

    async listTasks(input: z.infer<typeof orbitListTasks>) {
      requireOrbitProject(grant, input.project_id);
      const params = new URLSearchParams({ project_id: input.project_id });
      appendOptionalParam(params, "status_id", input.status_id);
      appendOptionalParam(params, "assignee_id", input.assignee_id);
      appendOptionalParam(params, "label_id", input.label_id);
      appendOptionalParam(params, "priority", input.priority);
      appendOptionalParam(params, "parent_task_id", input.parent_task_id);
      appendOptionalParam(params, "q", input.q);
      appendOptionalParam(params, "sort", input.sort);
      appendOptionalParam(params, "order", input.order);
      appendOptionalParam(params, "cursor", input.cursor);
      if (input.limit !== undefined) params.set("limit", String(input.limit));
      const result = await requestJson(`${wsPath}/tasks?${params}`, OrbitTaskListSchema);
      if (result.items.some((task) => task.project_id !== input.project_id)) {
        throw new IntegrationToolError("Orbit returned tasks outside the requested project.");
      }
      return {
        project_id: input.project_id,
        items: result.items,
        next_cursor: result.next_cursor ?? null,
      };
    },

    async getTask(input: z.infer<typeof orbitGetTask>) {
      const task = await readScopedTask(input.task);
      if (input.include_comments === false) return { task };
      const history = await api.readTaskComments({
        workspaceId: connection.workspaceId,
        taskId: task.id,
      });
      return {
        task,
        comments: history.comments,
        commentsComplete: history.complete,
      };
    },

    async createTask(input: z.infer<typeof orbitCreateTask>) {
      requireOrbitProject(grant, input.project_id);
      if (input.parent_task_id !== undefined) {
        await readScopedTask(input.parent_task_id);
      }
      let statusId = input.status_id;
      if (statusId === undefined) {
        const statuses = await api.listProjectStatuses({
          workspaceId: connection.workspaceId,
          projectId: input.project_id,
        });
        statusId =
          statuses.find((candidate) => candidate.category === "unstarted")?.id ?? statuses[0]?.id;
        if (statusId === undefined) {
          throw new IntegrationToolError(
            "This Orbit project has no workflow statuses; specify status_id explicitly.",
          );
        }
      }
      const body: Record<string, unknown> = {
        project_id: input.project_id,
        status_id: statusId,
        title: input.title,
      };
      copyDefinedFields(input, body, [
        "description",
        "priority",
        "assignee_ids",
        "label_ids",
        "parent_task_id",
        "due_start_at",
        "due_at",
        "estimate",
      ]);
      const task = await requestJson(`${wsPath}/tasks`, OrbitTaskRecordSchema, {
        method: "POST",
        body,
      });
      return { task };
    },

    async updateTask(input: z.infer<typeof orbitUpdateTask>) {
      const current = await readScopedTask(input.task);
      if (typeof input.parent_task_id === "string") {
        await readScopedTask(input.parent_task_id);
      }
      const expectedVersion = input.expected_version ?? current.version;
      if (expectedVersion === undefined) {
        throw new IntegrationToolError("Orbit did not report the task's current version.");
      }
      const body: Record<string, unknown> = { expected_version: expectedVersion };
      copyDefinedFields(input, body, [
        "title",
        "description",
        "status_id",
        "priority",
        "assignee_ids",
        "label_ids",
        "parent_task_id",
        "due_start_at",
        "due_at",
        "estimate",
      ]);
      if (Object.keys(body).length === 1) {
        throw new IntegrationToolError("Provide at least one field to update on the Orbit task.");
      }
      const task = await requestJson(
        `${wsPath}/tasks/${encodeURIComponent(current.id)}`,
        OrbitTaskRecordSchema,
        { method: "PATCH", body },
      );
      return { task };
    },

    async commentTask(input: z.infer<typeof orbitCommentTask>) {
      const current = await readScopedTask(input.task);
      const comment = await requestJson(
        `${wsPath}/tasks/${encodeURIComponent(current.id)}/comments`,
        OrbitCreatedCommentSchema,
        { method: "POST", body: { body: input.body } },
      );
      return { id: comment.id, task_id: current.id, project_id: current.project_id };
    },

    async postChat(input: z.infer<typeof orbitPostChat>) {
      if (connection.chatWebhookId === null || connection.chatWebhookSecret === null) {
        throw new IntegrationToolError(
          "This Orbit connection does not have a chat webhook configured.",
        );
      }
      await api.postChatMessage({
        workspaceId: connection.workspaceId,
        text: input.text,
        ...(input.thread_ts === undefined ? {} : { threadTs: input.thread_ts }),
      });
      return {
        posted: true,
        ...(input.thread_ts === undefined ? {} : { thread_ts: input.thread_ts }),
      };
    },
  };
}

function appendOptionalParam(params: URLSearchParams, key: string, value: string | undefined) {
  if (value !== undefined) params.set(key, value);
}

function copyDefinedFields<T extends Record<string, unknown>>(
  source: T,
  target: Record<string, unknown>,
  keys: readonly (keyof T & string)[],
) {
  for (const key of keys) {
    if (source[key] !== undefined) target[key] = source[key];
  }
}

async function readProblemDetail(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "detail" in body) {
      const detail = Reflect.get(body, "detail");
      if (typeof detail === "string" && detail.trim().length > 0) return detail.trim();
    }
    return undefined;
  } catch {
    return undefined;
  }
}
