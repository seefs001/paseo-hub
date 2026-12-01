import { z } from "zod";
import { ChoiceSelectionSchema } from "../../conversation-choices/index.js";

const OrbitIdSchema = z.string().min(1);

const OrbitTaskActorSchema = z.object({
  userId: OrbitIdSchema.nullable(),
  apiTokenId: OrbitIdSchema.nullable(),
  serviceAccountId: OrbitIdSchema.nullable(),
  serviceAccountName: z.string().min(1).nullable(),
});

const OrbitTaskSchema = z.object({
  id: OrbitIdSchema,
  projectId: OrbitIdSchema,
  number: z.number().int().optional(),
  identifier: z.string().min(1).optional(),
  statusId: OrbitIdSchema.nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  priority: z.string().nullable(),
  assigneeIds: z.array(OrbitIdSchema),
  labelIds: z.array(OrbitIdSchema),
  dueStartAt: z.string().nullable(),
  dueAt: z.string().nullable(),
  parentTaskId: OrbitIdSchema.nullable(),
  url: z.string().url().optional(),
  version: z.number().optional(),
  deletedAt: z.string().nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

const OrbitStringTransitionSchema = z.object({
  from: z.string().nullable(),
  to: z.string().nullable(),
});

const OrbitIdSetChangeSchema = z.object({
  added: z.array(OrbitIdSchema),
  removed: z.array(OrbitIdSchema),
});

const OrbitTaskChangesSchema = z.object({
  project: OrbitStringTransitionSchema.optional(),
  status: z.union([OrbitStringTransitionSchema, z.literal(true)]).optional(),
  priority: OrbitStringTransitionSchema.optional(),
  assignees: OrbitIdSetChangeSchema.optional(),
  labels: OrbitIdSetChangeSchema.optional(),
  title: OrbitStringTransitionSchema.optional(),
  description: z.literal(true).optional(),
  deletedAt: z.literal(true).optional(),
  parent: z.literal(true).optional(),
  duplicateOf: z.literal(true).optional(),
});

export const NormalizedOrbitTaskEventSchema = z.object({
  type: z.literal("task"),
  action: z.enum(["created", "updated", "deleted"]),
  id: OrbitIdSchema,
  workspaceId: OrbitIdSchema,
  occurredAt: z.string().datetime().optional(),
  originAction: z.string().min(1).optional(),
  movedOut: z.boolean(),
  projectId: OrbitIdSchema,
  actor: OrbitTaskActorSchema,
  task: OrbitTaskSchema,
  changes: OrbitTaskChangesSchema,
});

const OrbitChatAuthorSchema = z.object({
  id: OrbitIdSchema,
  username: z.string().min(1),
});

export const NormalizedOrbitChatMentionEventSchema = z.object({
  type: z.literal("chat_mention"),
  id: OrbitIdSchema,
  workspaceId: OrbitIdSchema,
  webhookId: OrbitIdSchema,
  channelId: OrbitIdSchema,
  messageTs: z.string().min(1),
  threadTs: z.string().min(1),
  isThreadReply: z.boolean(),
  text: z.string(),
  author: OrbitChatAuthorSchema,
  occurredAt: z.string().datetime().optional(),
});

export const NormalizedOrbitChatThreadMessageEventSchema = z.object({
  type: z.literal("chat_thread_message"),
  id: OrbitIdSchema,
  workspaceId: OrbitIdSchema,
  webhookId: OrbitIdSchema,
  channelId: OrbitIdSchema,
  messageTs: z.string().min(1),
  threadTs: z.string().min(1),
  isThreadReply: z.boolean(),
  text: z.string(),
  author: OrbitChatAuthorSchema,
  occurredAt: z.string().datetime().optional(),
});

export const NormalizedOrbitChatChoiceEventSchema = z.object({
  type: z.literal("chat_choice"),
  id: OrbitIdSchema,
  workspaceId: OrbitIdSchema,
  webhookId: OrbitIdSchema,
  channelId: OrbitIdSchema,
  messageTs: z.string().min(1),
  threadTs: z.string().min(1),
  author: OrbitChatAuthorSchema,
  choice: ChoiceSelectionSchema,
  occurredAt: z.string().datetime().optional(),
});

export const NormalizedOrbitEventSchema = z.discriminatedUnion("type", [
  NormalizedOrbitTaskEventSchema,
  NormalizedOrbitChatMentionEventSchema,
  NormalizedOrbitChatThreadMessageEventSchema,
  NormalizedOrbitChatChoiceEventSchema,
]);

export type NormalizedOrbitTask = z.infer<typeof OrbitTaskSchema>;
export type NormalizedOrbitTaskChanges = z.infer<typeof OrbitTaskChangesSchema>;
export type NormalizedOrbitTaskEvent = z.infer<typeof NormalizedOrbitTaskEventSchema>;
export type NormalizedOrbitChatMentionEvent = z.infer<typeof NormalizedOrbitChatMentionEventSchema>;
export type NormalizedOrbitChatThreadMessageEvent = z.infer<
  typeof NormalizedOrbitChatThreadMessageEventSchema
>;
export type NormalizedOrbitChatChoiceEvent = z.infer<typeof NormalizedOrbitChatChoiceEventSchema>;
export type NormalizedOrbitEvent = z.infer<typeof NormalizedOrbitEventSchema>;

export function orbitTaskConversationKey(workspaceId: string, taskId: string): string {
  return JSON.stringify(["orbit", "task", workspaceId, taskId]);
}

export function orbitChatConversationKey(
  workspaceId: string,
  channelId: string,
  threadTs: string,
): string {
  return JSON.stringify(["orbit", "chat", workspaceId, channelId, threadTs]);
}

export function normalizeOrbitTaskEvent(payload: unknown): NormalizedOrbitTaskEvent | undefined {
  if (!isRecord(payload)) return undefined;
  const action = readTaskAction(payload["type"]);
  const id = readString(payload["id"]);
  const workspaceId = readString(payload["workspace_id"]);
  const data = asRecord(payload["data"]);
  if (action === undefined || id === undefined || workspaceId === undefined || data === undefined) {
    return undefined;
  }

  const movedOut = data["moved_out"] === true || payload["moved_out"] === true;
  const changes = normalizeTaskChanges(data["changes"]);
  const rawTask = asRecord(data["task"]);
  const projectId =
    readString(rawTask?.["project_id"]) ??
    readString(data["project_id"]) ??
    readString(changes.project?.to) ??
    readString(changes.project?.from);
  if (projectId === undefined) return undefined;

  const task = normalizeTask(rawTask, data, projectId);
  if (task === undefined) return undefined;

  const occurredAt = readDate(payload["occurred_at"]);
  const originAction =
    readString(asRecord(payload["origin"])?.["action"]) ?? readString(payload["origin_action"]);

  const parsed = NormalizedOrbitTaskEventSchema.safeParse({
    type: "task",
    action,
    id,
    workspaceId,
    ...(occurredAt === undefined ? {} : { occurredAt }),
    ...(originAction === undefined ? {} : { originAction }),
    movedOut,
    projectId,
    actor: normalizeTaskActor(payload["actor"]),
    task,
    changes,
  });
  return parsed.success ? parsed.data : undefined;
}

export function normalizeOrbitChatEvent(
  payload: unknown,
): NormalizedOrbitChatMentionEvent | NormalizedOrbitChatThreadMessageEvent | undefined {
  const envelope = readChatEnvelope(payload);
  if (envelope === undefined) return undefined;
  const message = readChatMessage(envelope.inner);
  if (message === undefined) return undefined;

  const isThreadReply =
    message.rawThreadTs !== undefined && message.rawThreadTs !== message.messageTs;
  if (message.eventType === "message" && !isThreadReply) return undefined;

  const occurredAt =
    readUnixSeconds(envelope.eventTime) ?? readChatTsDate(message.messageTs) ?? undefined;
  const base = {
    id: envelope.id,
    workspaceId: envelope.workspaceId,
    webhookId: envelope.webhookId,
    channelId: message.channelId,
    messageTs: message.messageTs,
    threadTs: message.rawThreadTs ?? message.messageTs,
    isThreadReply,
    text: message.text,
    author: { id: message.userId, username: message.username },
    ...(occurredAt === undefined ? {} : { occurredAt }),
  };

  if (message.eventType === "app_mention") {
    const parsed = NormalizedOrbitChatMentionEventSchema.safeParse({
      ...base,
      type: "chat_mention",
    });
    return parsed.success ? parsed.data : undefined;
  }

  const parsed = NormalizedOrbitChatThreadMessageEventSchema.safeParse({
    ...base,
    type: "chat_thread_message",
  });
  return parsed.success ? parsed.data : undefined;
}

function readChatEnvelope(payload: unknown):
  | {
      id: string;
      workspaceId: string;
      webhookId: string;
      eventTime: unknown;
      inner: Record<string, unknown>;
    }
  | undefined {
  if (!isRecord(payload) || payload["type"] !== "event_callback") return undefined;
  const id = readString(payload["event_id"]);
  const workspaceId = readString(payload["team_id"]);
  const webhookId = readString(payload["api_app_id"]);
  const inner = asRecord(payload["event"]);
  if (
    id === undefined ||
    workspaceId === undefined ||
    webhookId === undefined ||
    inner === undefined
  ) {
    return undefined;
  }
  return { id, workspaceId, webhookId, eventTime: payload["event_time"], inner };
}

function readChatMessage(inner: Record<string, unknown>):
  | {
      eventType: "app_mention" | "message";
      channelId: string;
      messageTs: string;
      rawThreadTs: string | undefined;
      userId: string;
      username: string;
      text: string;
    }
  | undefined {
  if (readString(inner["bot_id"]) !== undefined || inner["subtype"] === "bot_message") {
    return undefined;
  }
  const eventType = inner["type"];
  if (eventType !== "app_mention" && eventType !== "message") return undefined;

  const channelId = readString(inner["channel"]);
  const messageTs = readString(inner["ts"]);
  const userId = readString(inner["user"]);
  const text = typeof inner["text"] === "string" ? inner["text"] : undefined;
  if (
    channelId === undefined ||
    messageTs === undefined ||
    userId === undefined ||
    text === undefined
  ) {
    return undefined;
  }
  return {
    eventType,
    channelId,
    messageTs,
    rawThreadTs: readString(inner["thread_ts"]),
    userId,
    username: readChatUsername(inner, userId),
    text,
  };
}

function readChatUsername(inner: Record<string, unknown>, fallbackUserId: string): string {
  const profile = asRecord(inner["user_profile"]);
  return (
    readString(inner["username"]) ??
    readString(profile?.["name"]) ??
    readString(profile?.["display_name"]) ??
    readString(profile?.["real_name"]) ??
    fallbackUserId
  );
}

function readTaskAction(value: unknown): "created" | "updated" | "deleted" | undefined {
  if (value === "task.created") return "created";
  if (value === "task.updated") return "updated";
  if (value === "task.deleted") return "deleted";
  return undefined;
}

function normalizeTaskActor(value: unknown): z.infer<typeof OrbitTaskActorSchema> {
  const actor = asRecord(value);
  return {
    userId: readString(actor?.["user_id"]) ?? null,
    apiTokenId: readString(actor?.["api_token_id"]) ?? null,
    serviceAccountId: readString(actor?.["service_account_id"]) ?? null,
    serviceAccountName: readString(actor?.["service_account_name"]) ?? null,
  };
}

function normalizeTask(
  rawTask: Record<string, unknown> | undefined,
  data: Record<string, unknown>,
  fallbackProjectId: string,
): NormalizedOrbitTask | undefined {
  const taskId = readString(rawTask?.["id"]) ?? readString(data["task_id"]);
  if (taskId === undefined) return undefined;
  const source = rawTask ?? {};
  return {
    id: taskId,
    projectId: readString(source["project_id"]) ?? fallbackProjectId,
    statusId: readString(source["status_id"]) ?? null,
    title: readNullableString(source["title"]) ?? null,
    description: readNullableString(source["description"]) ?? null,
    priority: readNullableString(source["priority"]) ?? null,
    assigneeIds: readIdArray(source["assignee_ids"] ?? source["assignees"]),
    labelIds: readIdArray(source["label_ids"] ?? source["labels"]),
    dueStartAt: readNullableString(source["due_start_at"]) ?? null,
    dueAt: readNullableString(source["due_at"]) ?? null,
    parentTaskId: readString(source["parent_task_id"]) ?? null,
    ...readOptionalTaskFields(source),
  };
}

function readOptionalTaskFields(
  source: Record<string, unknown>,
): Partial<
  Pick<
    NormalizedOrbitTask,
    "number" | "identifier" | "url" | "version" | "deletedAt" | "createdAt" | "updatedAt"
  >
> {
  const number = readInteger(source["number"]);
  const identifier = readString(source["identifier"]);
  const url = readValidUrl(source["url"]);
  const version = readFiniteNumber(source["version"]);
  const createdAt = readString(source["created_at"]);
  const updatedAt = readString(source["updated_at"]);
  const deletedAt = hasOwn(source, "deleted_at")
    ? (readNullableString(source["deleted_at"]) ?? null)
    : undefined;
  return {
    ...(number === undefined ? {} : { number }),
    ...(identifier === undefined ? {} : { identifier }),
    ...(url === undefined ? {} : { url }),
    ...(version === undefined ? {} : { version }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

function normalizeTaskChanges(value: unknown): NormalizedOrbitTaskChanges {
  const raw = asRecord(value);
  if (raw === undefined) return {};
  const project = readTransition(raw["project"] ?? raw["project_id"]);
  const status = readStatusChange(raw["status"] ?? raw["status_id"]);
  const priority = readTransition(raw["priority"]);
  const assignees = readIdSetChange(raw["assignees"] ?? raw["assignee_ids"]);
  const labels = readIdSetChange(raw["labels"] ?? raw["label_ids"]);
  const title = readTransition(raw["title"]);
  const description = readPresenceFlag(raw["description"]);
  const deletedAt = readPresenceFlag(raw["deleted_at"] ?? raw["deletedAt"]);
  const parent = readPresenceFlag(raw["parent"] ?? raw["parent_task_id"]);
  const duplicateOf = readPresenceFlag(raw["duplicate_of"] ?? raw["duplicateOf"]);

  return {
    ...(project === undefined ? {} : { project }),
    ...(status === undefined ? {} : { status }),
    ...(priority === undefined ? {} : { priority }),
    ...(assignees === undefined ? {} : { assignees }),
    ...(labels === undefined ? {} : { labels }),
    ...(title === undefined ? {} : { title }),
    ...(description ? { description: true as const } : {}),
    ...(deletedAt ? { deletedAt: true as const } : {}),
    ...(parent ? { parent: true as const } : {}),
    ...(duplicateOf ? { duplicateOf: true as const } : {}),
  };
}

function readTransition(value: unknown): { from: string | null; to: string | null } | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  if (!hasOwn(record, "from") && !hasOwn(record, "to")) return undefined;
  const from = readNullableString(record["from"]);
  const to = readNullableString(record["to"]);
  if (
    (hasOwn(record, "from") && from === undefined) ||
    (hasOwn(record, "to") && to === undefined)
  ) {
    return undefined;
  }
  return { from: from ?? null, to: to ?? null };
}

function readStatusChange(
  value: unknown,
): { from: string | null; to: string | null } | true | undefined {
  if (value === true) return true;
  return readTransition(value);
}

function readIdSetChange(value: unknown): { added: string[]; removed: string[] } | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  if (!hasOwn(record, "added") && !hasOwn(record, "removed")) return undefined;
  return {
    added: readIdArray(record["added"]),
    removed: readIdArray(record["removed"]),
  };
}

function readPresenceFlag(value: unknown): boolean {
  return value === true || isRecord(value);
}

function readIdArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) {
      ids.push(item);
      continue;
    }
    const nestedId = readString(asRecord(item)?.["id"]);
    if (nestedId !== undefined) ids.push(nestedId);
  }
  return ids;
}

function readValidUrl(value: unknown): string | undefined {
  const text = readString(value);
  if (text === undefined) return undefined;
  return z.string().url().safeParse(text).success ? text : undefined;
}

function readInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readNullableString(value: unknown): string | null | undefined {
  return value === null || typeof value === "string" ? value : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readDate(value: unknown): string | undefined {
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  return undefined;
}

function readUnixSeconds(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return new Date(value * 1_000).toISOString();
  }
  return undefined;
}

function readChatTsDate(ts: string): string | undefined {
  if (!/^\d+(?:\.\d+)?$/u.test(ts)) return undefined;
  const seconds = Number(ts);
  if (!Number.isFinite(seconds)) return undefined;
  return new Date(seconds * 1_000).toISOString();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}
