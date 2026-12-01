import { z } from "zod";
import type { OrbitConnectionRecord } from "../../db/types.js";

/** Minimum Orbit API token scopes needed to read tasks/comments and post outcomes back. */
export const ORBIT_REQUIRED_SCOPES = ["tasks:read", "tasks:write"] as const;

/** Keep a task description plus its preceding comments within one bounded context window. */
export const ORBIT_TASK_CONTEXT_LIMIT = 50;
export const ORBIT_TASK_COMMENT_CONTEXT_LIMIT = ORBIT_TASK_CONTEXT_LIMIT - 1;
export const ORBIT_CHAT_CONTEXT_LIMIT = 50;
const ORBIT_API_TIMEOUT_MS = 15_000;
const ORBIT_UPLOAD_TIMEOUT_MS = 120_000;

const OrbitWorkspaceRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scopes: z.array(z.string()).optional(),
  project_ids: z.array(z.string()).optional(),
});

const OrbitMeResponseSchema = z.object({
  token: z.object({
    id: z.string().min(1),
    name: z.string().optional(),
    scopes: z.array(z.string()),
    project_ids: z.array(z.string()).optional(),
    expires_at: z.string().nullable().optional(),
  }),
  workspace: OrbitWorkspaceRefSchema.optional(),
  workspaces: z.array(OrbitWorkspaceRefSchema).optional(),
  user: z
    .object({
      id: z.string().min(1),
      email: z.string().optional(),
      display_name: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  service_account: z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
    })
    .nullable()
    .optional(),
});

const OrbitTaskResponseSchema = z.object({
  id: z.string().min(1),
  project_id: z.string().min(1),
  number: z.number().int().optional(),
  identifier: z.string().min(1).optional(),
  status_id: z.string().min(1).nullable().optional(),
  title: z.string(),
  description: z.string().nullable().optional(),
  priority: z.string().nullable().optional(),
  assignee_ids: z.array(z.string().min(1)).default([]),
  label_ids: z.array(z.string().min(1)).default([]),
  due_start_at: z.string().nullable().optional(),
  due_at: z.string().nullable().optional(),
  parent_task_id: z.string().nullable().optional(),
  url: z.string().url().optional(),
  version: z.number().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

const OrbitCommentSchema = z.object({
  id: z.string().min(1),
  task_id: z.string().min(1).optional(),
  author_id: z.string().min(1).nullable().optional(),
  author_service_account: z
    .object({ id: z.string().min(1), name: z.string().min(1) })
    .nullable()
    .optional(),
  body: z.string(),
  parent_id: z.string().nullable().optional(),
  created_at: z.string(),
});

const OrbitCommentListResponseSchema = z.object({
  items: z.array(OrbitCommentSchema),
  next_cursor: z.string().nullable().optional(),
});

const OrbitProjectSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  key: z.string().min(1).nullable().optional(),
});

const OrbitMemberSummarySchema = z.object({
  user_id: z.string().min(1),
  display_name: z.string().nullable().optional(),
});

const OrbitStatusSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1).nullable().optional(),
  position: z.number().optional(),
});

const OrbitLabelSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});

function paginatedListSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    next_cursor: z.string().nullable().optional(),
  });
}

const OrbitProjectListResponseSchema = paginatedListSchema(OrbitProjectSummarySchema);
const OrbitMemberListResponseSchema = paginatedListSchema(OrbitMemberSummarySchema);
const OrbitStatusListResponseSchema = paginatedListSchema(OrbitStatusSummarySchema);
const OrbitLabelListResponseSchema = paginatedListSchema(OrbitLabelSummarySchema);

const OrbitChatMessagesResponseSchema = z.object({
  ok: z.literal(true),
  messages: z.array(
    z.object({
      type: z.string().optional(),
      ts: z.string().min(1),
      thread_ts: z.string().nullable().optional(),
      user: z.string().nullable().optional(),
      username: z.string().nullable().optional(),
      bot_id: z.string().nullable().optional(),
      text: z.string(),
    }),
  ),
  next_before: z.string().nullable().optional(),
});

export interface ParsedOrbitChatWebhookUrl {
  origin: string;
  webhookId: string;
  secret: string;
}

export interface VerifiedOrbitWorkspace {
  baseUrl: string;
  workspaceId: string;
  workspaceName: string;
  apiTokenId: string;
  serviceAccountId: string | null;
  scopes: string[];
  tokenExpiresAt: Date | null;
  chatWebhook: ParsedOrbitChatWebhookUrl | null;
}

export interface OrbitProjectSummary {
  id: string;
  name: string;
  key: string | null;
}

export interface OrbitMemberSummary {
  id: string;
  name: string;
}

export interface OrbitStatusSummary {
  id: string;
  name: string;
  category: string | null;
  position: number;
}

export interface OrbitLabelSummary {
  id: string;
  name: string;
}

export interface OrbitWorkspaceOptions {
  projects: OrbitProjectSummary[];
  members: OrbitMemberSummary[];
}

export interface OrbitProjectOptions {
  statuses: OrbitStatusSummary[];
  labels: OrbitLabelSummary[];
}

export interface OrbitTaskDetails {
  id: string;
  projectId: string;
  number?: number;
  identifier?: string;
  statusId: string | null;
  title: string;
  description: string | null;
  priority: string | null;
  assigneeIds: string[];
  labelIds: string[];
  dueStartAt: string | null;
  dueAt: string | null;
  parentTaskId: string | null;
  url?: string;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface OrbitTaskComment {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; name?: string; serviceAccount?: boolean } | null;
}

export interface OrbitTaskCommentHistory {
  comments: OrbitTaskComment[];
  complete: boolean;
}

export interface OrbitChatMessage {
  ts: string;
  threadTs: string | null;
  userId: string | null;
  username: string | null;
  botId: string | null;
  text: string;
}

export interface OrbitChatThreadHistory {
  messages: OrbitChatMessage[];
  complete: boolean;
}

export interface OrbitChatButton {
  text: string;
  actionId: string;
  value: string;
  style?: "primary" | "danger";
}

export interface OrbitApiClient {
  listProjects(input: { workspaceId: string }): Promise<OrbitProjectSummary[]>;
  listMembers(input: { workspaceId: string }): Promise<OrbitMemberSummary[]>;
  listProjectStatuses(input: {
    workspaceId: string;
    projectId: string;
  }): Promise<OrbitStatusSummary[]>;
  listProjectLabels(input: {
    workspaceId: string;
    projectId: string;
  }): Promise<OrbitLabelSummary[]>;
  readTask(input: { workspaceId: string; taskId: string }): Promise<OrbitTaskDetails | undefined>;
  readTaskComments(input: {
    workspaceId: string;
    taskId: string;
  }): Promise<OrbitTaskCommentHistory>;
  createTaskComment(input: {
    workspaceId: string;
    taskId: string;
    body: string;
  }): Promise<{ id: string }>;
  uploadCommentAttachment(input: {
    workspaceId: string;
    taskId: string;
    commentId: string;
    name: string;
    mimeType: string;
    bytes: Buffer;
  }): Promise<void>;
  postChatMessage(input: {
    workspaceId: string;
    text: string;
    threadTs?: string;
    blocks?: readonly Record<string, unknown>[];
  }): Promise<void>;
  readChatThread(input: {
    workspaceId: string;
    threadTs: string;
    limit?: number;
  }): Promise<OrbitChatThreadHistory>;
  respondToChatAction(input: {
    workspaceId: string;
    responseUrl: string;
    body: Record<string, unknown>;
  }): Promise<void>;
}

export function parseOrbitBaseUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
      return undefined;
    }
    if (url.pathname !== "/" && url.pathname !== "") return undefined;
    if (url.search !== "" || url.hash !== "") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function parseOrbitChatWebhookUrl(value: string): ParsedOrbitChatWebhookUrl | undefined {
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
      return undefined;
    }
    if (url.search !== "" || url.hash !== "") return undefined;
    const match = /^\/api\/v1\/hooks\/chat\/([^/]+)\/([^/]+)$/u.exec(url.pathname);
    if (match === null) return undefined;
    const webhookId = match[1];
    const secret = match[2];
    if (!webhookId || !secret) return undefined;
    return { origin: url.origin, webhookId, secret };
  } catch {
    return undefined;
  }
}

export function hasRequiredOrbitScopes(scopes: readonly string[]): boolean {
  const granted = new Set(scopes);
  return ORBIT_REQUIRED_SCOPES.every((scope) => granted.has(scope));
}

export function orbitConnectionRequiresReauthorization(
  connection: Pick<OrbitConnectionRecord, "scopes" | "tokenExpiresAt">,
  now = new Date(),
): boolean {
  if (!hasRequiredOrbitScopes(connection.scopes)) return true;
  return connection.tokenExpiresAt !== null && connection.tokenExpiresAt.getTime() <= now.getTime();
}

export function buildOrbitChoiceBlocks(
  text: string,
  buttons: readonly OrbitChatButton[],
): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [{ type: "markdown", text }];
  if (buttons.length > 0) {
    blocks.push({
      type: "actions",
      block_id: "paseo_choices",
      elements: buttons.map((button) => ({
        type: "button",
        action_id: button.actionId,
        value: button.value,
        text: { type: "plain_text", text: button.text.slice(0, 75) },
        ...(button.style === undefined ? {} : { style: button.style }),
      })),
    });
  }
  return blocks;
}

export async function verifyOrbitCredentials(
  input: {
    baseUrl: string;
    apiToken: string;
    chatWebhookUrl?: string;
  },
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<VerifiedOrbitWorkspace> {
  const origin = parseOrbitBaseUrl(input.baseUrl);
  if (origin === undefined) throw new OrbitCredentialError("invalidBaseUrl");
  const chatWebhook = parseMatchingChatWebhook(input.chatWebhookUrl, origin);
  const request = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? ORBIT_API_TIMEOUT_MS;
  const me = await fetchOrbitMe(request, origin, input.apiToken, timeoutMs);
  if (chatWebhook !== null) {
    await verifyOrbitChatWebhook(request, chatWebhook, timeoutMs);
  }
  return { ...me, baseUrl: origin, chatWebhook };
}

function parseMatchingChatWebhook(
  chatWebhookUrl: string | undefined,
  origin: string,
): ParsedOrbitChatWebhookUrl | null {
  if (chatWebhookUrl === undefined) return null;
  const parsed = parseOrbitChatWebhookUrl(chatWebhookUrl);
  if (parsed === undefined || parsed.origin !== origin) {
    throw new OrbitCredentialError("invalidChatWebhookUrl");
  }
  return parsed;
}

async function fetchOrbitMe(
  request: typeof fetch,
  origin: string,
  apiToken: string,
  timeoutMs: number,
): Promise<Omit<VerifiedOrbitWorkspace, "baseUrl" | "chatWebhook">> {
  const response = await orbitFetch(
    request,
    `${origin}/api/public/v1/me`,
    { headers: { authorization: `Bearer ${apiToken}`, accept: "application/json" } },
    timeoutMs,
  );
  if (response.status === 401 || response.status === 403) {
    throw new OrbitCredentialError("apiTokenRejected", response.status);
  }
  throwOnOrbitHttpFailure(response);
  const parsed = OrbitMeResponseSchema.safeParse(await safeJson(response));
  if (!parsed.success) throw new OrbitCredentialError("invalidResponse", response.status);
  const workspace = parsed.data.workspaces?.[0] ?? parsed.data.workspace;
  if (workspace === undefined) throw new OrbitCredentialError("invalidResponse", response.status);
  const scopes = [...new Set(workspace.scopes ?? parsed.data.token.scopes)].sort();
  if (!hasRequiredOrbitScopes(scopes)) throw new OrbitCredentialError("missingScopes");
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    apiTokenId: parsed.data.token.id,
    serviceAccountId: parsed.data.service_account?.id ?? null,
    scopes,
    tokenExpiresAt: parseOptionalExpiry(parsed.data.token.expires_at),
  };
}

async function verifyOrbitChatWebhook(
  request: typeof fetch,
  chatWebhook: ParsedOrbitChatWebhookUrl,
  timeoutMs: number,
): Promise<void> {
  const response = await orbitFetch(
    request,
    `${chatWebhook.origin}/api/v1/hooks/chat/${encodeURIComponent(chatWebhook.webhookId)}/messages?limit=1`,
    { headers: { authorization: `Bearer ${chatWebhook.secret}`, accept: "application/json" } },
    timeoutMs,
  );
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    throw new OrbitCredentialError("chatWebhookRejected", response.status);
  }
  throwOnOrbitHttpFailure(response);
  if (!OrbitChatMessagesResponseSchema.safeParse(await safeJson(response)).success) {
    throw new OrbitCredentialError("invalidResponse", response.status);
  }
}

function parseOptionalExpiry(value: string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export type OrbitCredentialErrorCode =
  | "invalidBaseUrl"
  | "invalidChatWebhookUrl"
  | "apiTokenRejected"
  | "chatWebhookRejected"
  | "missingScopes"
  | "rateLimited"
  | "upstreamUnavailable"
  | "invalidResponse"
  | "timeout"
  | "network";

export class OrbitCredentialError extends Error {
  constructor(
    readonly code: OrbitCredentialErrorCode,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "OrbitCredentialError";
  }
}

export function createOrbitApiClient(options: {
  connectionForWorkspace(workspaceId: string): Promise<OrbitConnectionRecord | undefined>;
  fetch?: typeof fetch;
}): OrbitApiClient {
  const request = options.fetch ?? fetch;

  const requireConnection = async (workspaceId: string): Promise<OrbitConnectionRecord> => {
    const connection = await options.connectionForWorkspace(workspaceId);
    if (connection === undefined) throw new Error("Orbit connection unavailable");
    return connection;
  };

  const listPaginated = async <T>(
    connection: OrbitConnectionRecord,
    path: string,
    label: string,
    schema: z.ZodType<{ items: T[]; next_cursor?: string | null | undefined }>,
  ): Promise<T[]> => {
    const items: T[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const url = new URL(path, connection.baseUrl);
      url.searchParams.set("limit", "100");
      if (cursor !== null) url.searchParams.set("cursor", cursor);
      const response = await request(url, {
        headers: {
          authorization: `Bearer ${connection.apiToken}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(ORBIT_API_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Orbit ${label} HTTP ${response.status}`);
      const parsed = schema.parse(await response.json());
      items.push(...parsed.items);
      cursor = parsed.next_cursor ?? null;
      if (cursor === null) break;
    }
    return items;
  };

  return {
    async listProjects(input) {
      const connection = await requireConnection(input.workspaceId);
      const items = await listPaginated(
        connection,
        `/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/projects`,
        "list projects",
        OrbitProjectListResponseSchema,
      );
      const projects = new Map<string, OrbitProjectSummary>();
      for (const item of items) {
        projects.set(item.id, { id: item.id, name: item.name, key: item.key ?? null });
      }
      return [...projects.values()].sort((left, right) => left.name.localeCompare(right.name));
    },

    async listMembers(input) {
      const connection = await requireConnection(input.workspaceId);
      const items = await listPaginated(
        connection,
        `/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/members`,
        "list members",
        OrbitMemberListResponseSchema,
      );
      const members = new Map<string, OrbitMemberSummary>();
      for (const item of items) {
        const displayName = item.display_name?.trim();
        members.set(item.user_id, {
          id: item.user_id,
          name: displayName && displayName.length > 0 ? displayName : item.user_id,
        });
      }
      return [...members.values()].sort((left, right) => left.name.localeCompare(right.name));
    },

    async listProjectStatuses(input) {
      const connection = await requireConnection(input.workspaceId);
      const items = await listPaginated(
        connection,
        `/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/projects/${encodeURIComponent(input.projectId)}/statuses`,
        "list project statuses",
        OrbitStatusListResponseSchema,
      );
      const statuses = new Map<string, OrbitStatusSummary>();
      for (const item of items) {
        statuses.set(item.id, {
          id: item.id,
          name: item.name,
          category: item.category ?? null,
          position: item.position ?? Number.MAX_SAFE_INTEGER,
        });
      }
      return [...statuses.values()].sort(
        (left, right) => left.position - right.position || left.name.localeCompare(right.name),
      );
    },

    async listProjectLabels(input) {
      const connection = await requireConnection(input.workspaceId);
      const items = await listPaginated(
        connection,
        `/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/projects/${encodeURIComponent(input.projectId)}/labels`,
        "list project labels",
        OrbitLabelListResponseSchema,
      );
      const labels = new Map<string, OrbitLabelSummary>();
      for (const item of items) {
        labels.set(item.id, { id: item.id, name: item.name });
      }
      return [...labels.values()].sort((left, right) => left.name.localeCompare(right.name));
    },

    async readTask(input) {
      const connection = await requireConnection(input.workspaceId);
      const response = await request(
        `${connection.baseUrl}/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/tasks/${encodeURIComponent(input.taskId)}`,
        {
          headers: {
            authorization: `Bearer ${connection.apiToken}`,
            accept: "application/json",
          },
          signal: AbortSignal.timeout(ORBIT_API_TIMEOUT_MS),
        },
      );
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`Orbit read task HTTP ${response.status}`);
      const parsed = OrbitTaskResponseSchema.parse(await response.json());
      return {
        id: parsed.id,
        projectId: parsed.project_id,
        ...(parsed.number === undefined ? {} : { number: parsed.number }),
        ...(parsed.identifier === undefined ? {} : { identifier: parsed.identifier }),
        statusId: parsed.status_id ?? null,
        title: parsed.title,
        description: parsed.description ?? null,
        priority: parsed.priority ?? null,
        assigneeIds: parsed.assignee_ids,
        labelIds: parsed.label_ids,
        dueStartAt: parsed.due_start_at ?? null,
        dueAt: parsed.due_at ?? null,
        parentTaskId: parsed.parent_task_id ?? null,
        ...(parsed.url === undefined ? {} : { url: parsed.url }),
        ...(parsed.version === undefined ? {} : { version: parsed.version }),
        ...(parsed.created_at === undefined ? {} : { createdAt: parsed.created_at }),
        ...(parsed.updated_at === undefined ? {} : { updatedAt: parsed.updated_at }),
      };
    },

    async readTaskComments(input) {
      const connection = await requireConnection(input.workspaceId);
      const comments: OrbitTaskComment[] = [];
      let cursor: string | null = null;
      let complete = true;
      for (let page = 0; page < 5; page += 1) {
        const url = new URL(
          `/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/tasks/${encodeURIComponent(input.taskId)}/comments`,
          connection.baseUrl,
        );
        url.searchParams.set("limit", String(ORBIT_TASK_CONTEXT_LIMIT));
        if (cursor !== null) url.searchParams.set("cursor", cursor);
        const response = await request(url, {
          headers: {
            authorization: `Bearer ${connection.apiToken}`,
            accept: "application/json",
          },
          signal: AbortSignal.timeout(ORBIT_API_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`Orbit read comments HTTP ${response.status}`);
        const parsed = OrbitCommentListResponseSchema.parse(await response.json());
        for (const item of parsed.items) {
          comments.push({
            id: item.id,
            body: item.body,
            createdAt: item.created_at,
            author: parseCommentAuthor(item),
          });
        }
        cursor = parsed.next_cursor ?? null;
        if (cursor === null) break;
        if (comments.length >= ORBIT_TASK_COMMENT_CONTEXT_LIMIT * 4 || page === 4) {
          complete = false;
          break;
        }
      }
      return { comments, complete };
    },

    async createTaskComment(input) {
      const connection = await requireConnection(input.workspaceId);
      const response = await request(
        `${connection.baseUrl}/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/tasks/${encodeURIComponent(input.taskId)}/comments`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${connection.apiToken}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ body: input.body }),
          signal: AbortSignal.timeout(ORBIT_API_TIMEOUT_MS),
        },
      );
      if (!response.ok) throw new Error(`Orbit create comment HTTP ${response.status}`);
      const parsed = z.object({ id: z.string().min(1) }).parse(await response.json());
      return { id: parsed.id };
    },

    async uploadCommentAttachment(input) {
      const connection = await requireConnection(input.workspaceId);
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(input.bytes)], { type: input.mimeType }),
        input.name,
      );
      const response = await request(
        `${connection.baseUrl}/api/public/v1/workspaces/${encodeURIComponent(connection.workspaceId)}/tasks/${encodeURIComponent(input.taskId)}/comments/${encodeURIComponent(input.commentId)}/attachments`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${connection.apiToken}`,
          },
          body: form,
          signal: AbortSignal.timeout(ORBIT_UPLOAD_TIMEOUT_MS),
        },
      );
      if (!response.ok) throw new Error(`Orbit comment attachment HTTP ${response.status}`);
    },

    async postChatMessage(input) {
      const connection = await requireConnection(input.workspaceId);
      if (connection.chatWebhookId === null || connection.chatWebhookSecret === null) {
        throw new Error("Orbit chat webhook is not configured for this workspace");
      }
      const response = await request(
        `${connection.baseUrl}/api/v1/hooks/chat/${encodeURIComponent(connection.chatWebhookId)}/${encodeURIComponent(connection.chatWebhookSecret)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text: input.text,
            ...(input.threadTs === undefined ? {} : { thread_ts: input.threadTs }),
            ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
          }),
          signal: AbortSignal.timeout(ORBIT_API_TIMEOUT_MS),
        },
      );
      if (!response.ok) throw new Error(`Orbit chat webhook HTTP ${response.status}`);
    },

    async readChatThread(input) {
      const connection = await requireConnection(input.workspaceId);
      if (connection.chatWebhookId === null || connection.chatWebhookSecret === null) {
        throw new Error("Orbit chat webhook is not configured for this workspace");
      }
      const url = new URL(
        `/api/v1/hooks/chat/${encodeURIComponent(connection.chatWebhookId)}/messages`,
        connection.baseUrl,
      );
      url.searchParams.set("thread_ts", input.threadTs);
      url.searchParams.set("limit", String(input.limit ?? ORBIT_CHAT_CONTEXT_LIMIT));
      const response = await request(url, {
        headers: {
          authorization: `Bearer ${connection.chatWebhookSecret}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(ORBIT_API_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Orbit chat thread read HTTP ${response.status}`);
      const parsed = OrbitChatMessagesResponseSchema.parse(await response.json());
      return {
        messages: parsed.messages.map((message) => ({
          ts: message.ts,
          threadTs: message.thread_ts ?? null,
          userId: message.user ?? null,
          username: message.username ?? null,
          botId: message.bot_id ?? null,
          text: message.text,
        })),
        complete: (parsed.next_before ?? null) === null,
      };
    },

    async respondToChatAction(input) {
      const connection = await requireConnection(input.workspaceId);
      // Guard against SSRF: Orbit response_url must point back to the connected Orbit origin.
      const parsedUrl = new URL(input.responseUrl);
      if (parsedUrl.origin !== connection.baseUrl) {
        throw new Error("Orbit response_url origin mismatch");
      }
      const response = await request(parsedUrl.toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input.body),
        signal: AbortSignal.timeout(ORBIT_API_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Orbit chat action response HTTP ${response.status}`);
    },
  };
}

function parseCommentAuthor(item: z.infer<typeof OrbitCommentSchema>): OrbitTaskComment["author"] {
  if (item.author_service_account !== null && item.author_service_account !== undefined) {
    return {
      id: item.author_service_account.id,
      name: item.author_service_account.name,
      serviceAccount: true,
    };
  }
  if (item.author_id !== null && item.author_id !== undefined) {
    return { id: item.author_id };
  }
  return null;
}

async function orbitFetch(
  request: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  try {
    return await request(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const timeout =
      error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
    throw new OrbitCredentialError(timeout ? "timeout" : "network", undefined, { cause: error });
  }
}

function throwOnOrbitHttpFailure(response: Response): void {
  if (response.ok) return;
  if (response.status === 429) throw new OrbitCredentialError("rateLimited", response.status);
  throw new OrbitCredentialError("upstreamUnavailable", response.status);
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}
