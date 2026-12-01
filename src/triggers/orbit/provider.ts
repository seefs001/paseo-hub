import type { ProjectConfigurationStore } from "../../configuration/store.js";
import { reportFailure } from "../../failures/index.js";
import {
  ORBIT_CHAT_CONTEXT_LIMIT,
  ORBIT_TASK_COMMENT_CONTEXT_LIMIT,
  type OrbitApiClient,
  type OrbitChatMessage,
  type OrbitTaskComment,
} from "../../providers/orbit/client.js";
import type { TriggerProvider, TriggerProviderMatch } from "../index.js";
import { matchesInputFilters, parseInvocation } from "../invocation.js";
import {
  NormalizedOrbitEventSchema,
  orbitChatConversationKey,
  orbitTaskConversationKey,
  type NormalizedOrbitChatChoiceEvent,
  type NormalizedOrbitChatMentionEvent,
  type NormalizedOrbitChatThreadMessageEvent,
  type NormalizedOrbitEvent,
  type NormalizedOrbitTaskEvent,
} from "./events.js";
import {
  matchOrbitTriggers,
  orbitEventHasTrigger,
  readOrbitInvocationMessage,
  stripLeadingOrbitMention,
} from "./match.js";

export const ORBIT_EVENT_SOURCES = [
  "orbit.task",
  "orbit.mention",
  "orbit.thread_message",
  "orbit.choice_selected",
] as const;

export interface OrbitTaskOutputContext {
  provider: "orbit";
  kind: "task";
  connectionId: string | null;
  workspaceId: string;
  projectId: string;
  taskId: string;
}

export interface OrbitChatOutputContext {
  provider: "orbit";
  kind: "chat";
  connectionId: string | null;
  workspaceId: string;
  channelId: string;
  threadTs: string;
  messageTs: string;
}

export type OrbitOutputContext = OrbitTaskOutputContext | OrbitChatOutputContext;

export interface OrbitTaskEventData {
  event_type: "task";
  action: "created" | "updated" | "deleted";
  delivery_id: string;
  connection_id: string | null;
  workspace: { id: string };
  project: { id: string };
  actor: {
    user_id: string | null;
    api_token_id: string | null;
    service_account_id: string | null;
    service_account_name: string | null;
  };
  task: {
    id: string;
    project_id: string;
    number?: number;
    identifier?: string;
    status_id: string | null;
    title: string | null;
    description: string | null;
    priority: string | null;
    assignee_ids: string[];
    label_ids: string[];
    due_start_at: string | null;
    due_at: string | null;
    parent_task_id: string | null;
    url?: string;
  };
  trigger_thread_context:
    | {
        status: "deferred";
        kind: "task";
        task: { id: string };
        before: { created_at: string };
      }
    | { status: "unavailable" };
}

export interface OrbitChatEventData {
  event_type: "chat_mention" | "chat_thread_message" | "chat_choice";
  delivery_id: string;
  connection_id: string | null;
  workspace: { id: string };
  channel: { id: string };
  author: { id: string; username: string };
  choice?: {
    label: string;
    index: number;
    question_message: { ts: string };
    user: { id: string; username: string };
  };
  trigger_message: {
    ts: string;
    thread_ts: string;
    text: string;
    body: string;
    author: { id: string; username: string };
    created_at: string | null;
  };
  trigger_thread_context:
    | {
        status: "deferred";
        kind: "chat";
        channel: { id: string };
        thread: { ts: string };
        before: { ts: string };
      }
    | { status: "not_applicable" };
}

export type OrbitEventData = OrbitTaskEventData | OrbitChatEventData;

export interface OrbitTriggerContext {
  provider: "orbit";
  organizationId: string;
  target: OrbitOutputContext;
  event: { orbit: OrbitEventData };
}

export interface OrbitContextMessage {
  id: string;
  content: string;
  author: { id: string; name?: string; serviceAccount?: boolean; bot?: boolean } | null;
  created_at: string | null;
}

export type OrbitMaterializedContext =
  | {
      orbit: Omit<OrbitTaskEventData, "trigger_thread_context"> & {
        thread: {
          status: "available" | "incomplete" | "unavailable";
          messages: OrbitContextMessage[];
        };
      };
    }
  | {
      orbit: Omit<OrbitChatEventData, "trigger_thread_context"> & {
        thread: {
          status: "available" | "incomplete" | "unavailable" | "not_applicable";
          messages: OrbitContextMessage[];
        };
      };
    };

export function createOrbitTriggerProvider(options: {
  configurationStoreForProject: (projectId: string) => ProjectConfigurationStore;
  client?: Pick<OrbitApiClient, "readTaskComments" | "readChatThread">;
  /** Whether a project already has an agent conversation under this continuation key. */
  hasConversation?: (projectId: string, conversationKey: string) => Promise<boolean>;
}): TriggerProvider<"orbit", OrbitTriggerContext, OrbitOutputContext, OrbitMaterializedContext> {
  return {
    name: "orbit",
    eventNames: ORBIT_EVENT_SOURCES,
    async match(externalTrigger) {
      const event = NormalizedOrbitEventSchema.parse(externalTrigger.payload);
      if (event.type === "chat_choice" && event.choice.projectId !== externalTrigger.projectId) {
        return "trigger_filters_rejected";
      }
      const stored = await options
        .configurationStoreForProject(externalTrigger.projectId)
        .getRevision(externalTrigger.configurationRevisionId);
      if (stored === undefined) return "configuration_unavailable";
      if (!orbitEventHasTrigger(stored.configuration, event)) return "no_trigger_for_source";

      const conversation = conversationForEvent(event);
      if (
        event.type === "chat_thread_message" &&
        (options.hasConversation === undefined ||
          !(await options.hasConversation(externalTrigger.projectId, conversation.key)))
      ) {
        return "trigger_filters_rejected";
      }

      const matchedTriggers = matchOrbitTriggers(
        stored.configuration,
        event,
        externalTrigger.connectionId,
      );
      if (matchedTriggers.length === 0) return "trigger_filters_rejected";

      const outputContext = buildOutputContext(event, externalTrigger.connectionId ?? null);
      const triggerContext: OrbitTriggerContext = {
        provider: "orbit",
        organizationId: externalTrigger.organizationId,
        target: outputContext,
        event: {
          orbit: buildEventData(
            event,
            externalTrigger.deliveryId,
            externalTrigger.connectionId ?? null,
          ),
        },
      };

      const matches: TriggerProviderMatch<OrbitTriggerContext, OrbitOutputContext>[] = [];
      const prompt = promptForEvent(event);
      for (const candidate of matchedTriggers) {
        const compiled = stored.configuration.triggers.find(
          (trigger) => trigger.name === candidate.name,
        );
        if (compiled === undefined) {
          throw new Error(`compiled trigger not found: ${candidate.name}`);
        }
        const invocation = parseInvocation(
          prompt,
          compiled.inputs,
          undefined,
          readOrbitInvocationMessage(event, compiled.filters),
        );
        if (
          invocation.status === "accepted" &&
          !matchesInputFilters(invocation.inputs, compiled.filters?.inputs)
        ) {
          continue;
        }
        const base = {
          conversation,
          triggerName: candidate.name,
          triggerContext,
          outputContext,
          configurationRevisionId: stored.revision.id,
          hubConfig: stored.configuration,
        };
        matches.push(
          invocation.status === "accepted" ? { ...base, invocation } : { ...base, invocation },
        );
      }
      if (matches.length === 0) return "trigger_filters_rejected";
      return event.type === "chat_thread_message" || event.type === "chat_choice"
        ? matches.slice(0, 1)
        : matches;
    },
    async materializeContext(launch): Promise<OrbitMaterializedContext> {
      const orbit = launch.triggerContext.event.orbit;
      if (orbit.event_type === "task") {
        return materializeTaskContext(orbit, options.client);
      }
      return materializeChatContext(orbit, options.client);
    },
  };
}

async function materializeTaskContext(
  orbit: OrbitTaskEventData,
  client: Pick<OrbitApiClient, "readTaskComments"> | undefined,
): Promise<OrbitMaterializedContext> {
  const { trigger_thread_context: locator, ...taskData } = orbit;
  const root = taskRootMessage(taskData.task);
  if (locator.status !== "deferred" || client === undefined) {
    return { orbit: { ...taskData, thread: { status: "unavailable", messages: [root] } } };
  }
  try {
    const history = await client.readTaskComments({
      workspaceId: taskData.workspace.id,
      taskId: locator.task.id,
    });
    const triggerAt = Date.parse(locator.before.created_at);
    let hasInvalidTimestamp = false;
    const causalComments = history.comments.filter((comment) => {
      const commentAt = Date.parse(comment.createdAt);
      if (!Number.isFinite(commentAt)) {
        hasInvalidTimestamp = true;
        return false;
      }
      return Number.isFinite(triggerAt) && commentAt < triggerAt;
    });
    const sorted = [...causalComments].sort(compareTaskComments);
    const bounded = sorted.slice(-ORBIT_TASK_COMMENT_CONTEXT_LIMIT).map(taskCommentMessage);
    const complete =
      history.complete &&
      !hasInvalidTimestamp &&
      causalComments.length <= ORBIT_TASK_COMMENT_CONTEXT_LIMIT;
    return {
      orbit: {
        ...taskData,
        thread: { status: complete ? "available" : "incomplete", messages: [root, ...bounded] },
      },
    };
  } catch (error) {
    reportFailure(
      error,
      { operation: "orbit.task.history.hydrate", component: "triggers", provider: "orbit" },
      { diagnostic: { workspaceId: taskData.workspace.id, taskId: locator.task.id } },
    );
    return { orbit: { ...taskData, thread: { status: "unavailable", messages: [root] } } };
  }
}

async function materializeChatContext(
  orbit: OrbitChatEventData,
  client: Pick<OrbitApiClient, "readChatThread"> | undefined,
): Promise<OrbitMaterializedContext> {
  const { trigger_thread_context: locator, ...chatData } = orbit;
  if (locator.status === "not_applicable") {
    return { orbit: { ...chatData, thread: { status: "not_applicable", messages: [] } } };
  }
  if (client === undefined) {
    return { orbit: { ...chatData, thread: { status: "unavailable", messages: [] } } };
  }
  try {
    const history = await client.readChatThread({
      workspaceId: chatData.workspace.id,
      threadTs: locator.thread.ts,
      limit: ORBIT_CHAT_CONTEXT_LIMIT,
    });
    const preceding = history.messages
      .filter(
        (message) =>
          message.ts !== locator.before.ts && compareChatTs(message.ts, locator.before.ts) < 0,
      )
      .sort((left, right) => compareChatTs(left.ts, right.ts));
    const bounded = preceding.slice(-ORBIT_CHAT_CONTEXT_LIMIT).map(chatContextMessage);
    const complete = history.complete && preceding.length <= ORBIT_CHAT_CONTEXT_LIMIT;
    return {
      orbit: {
        ...chatData,
        thread: { status: complete ? "available" : "incomplete", messages: bounded },
      },
    };
  } catch (error) {
    reportFailure(
      error,
      { operation: "orbit.chat.history.hydrate", component: "triggers", provider: "orbit" },
      { diagnostic: { workspaceId: chatData.workspace.id, threadTs: locator.thread.ts } },
    );
    return { orbit: { ...chatData, thread: { status: "unavailable", messages: [] } } };
  }
}

function conversationForEvent(event: NormalizedOrbitEvent): { key: string; label: string } {
  if (event.type === "task") {
    return {
      key: orbitTaskConversationKey(event.workspaceId, event.task.id),
      label: "Orbit task",
    };
  }
  if (event.type === "chat_choice") {
    return { key: event.choice.conversationKey, label: "Orbit thread" };
  }
  return {
    key: orbitChatConversationKey(event.workspaceId, event.channelId, event.threadTs),
    label: "Orbit thread",
  };
}

function buildOutputContext(
  event: NormalizedOrbitEvent,
  connectionId: string | null,
): OrbitOutputContext {
  if (event.type === "task") {
    return {
      provider: "orbit",
      kind: "task",
      connectionId,
      workspaceId: event.workspaceId,
      projectId: event.projectId,
      taskId: event.task.id,
    };
  }
  return {
    provider: "orbit",
    kind: "chat",
    connectionId,
    workspaceId: event.workspaceId,
    channelId: event.channelId,
    threadTs: event.threadTs,
    messageTs: event.messageTs,
  };
}

function buildEventData(
  event: NormalizedOrbitEvent,
  deliveryId: string,
  connectionId: string | null,
): OrbitEventData {
  if (event.type === "task") {
    return buildTaskEventData(event, deliveryId, connectionId);
  }
  return buildChatEventData(event, deliveryId, connectionId);
}

function buildTaskEventData(
  event: NormalizedOrbitTaskEvent,
  deliveryId: string,
  connectionId: string | null,
): OrbitTaskEventData {
  const { task } = event;
  return {
    event_type: "task",
    action: event.action,
    delivery_id: deliveryId,
    connection_id: connectionId,
    workspace: { id: event.workspaceId },
    project: { id: event.projectId },
    actor: {
      user_id: event.actor.userId,
      api_token_id: event.actor.apiTokenId,
      service_account_id: event.actor.serviceAccountId,
      service_account_name: event.actor.serviceAccountName,
    },
    task: {
      id: task.id,
      project_id: task.projectId,
      ...(task.number === undefined ? {} : { number: task.number }),
      ...(task.identifier === undefined ? {} : { identifier: task.identifier }),
      status_id: task.statusId,
      title: task.title,
      description: task.description,
      priority: task.priority,
      assignee_ids: task.assigneeIds,
      label_ids: task.labelIds,
      due_start_at: task.dueStartAt,
      due_at: task.dueAt,
      parent_task_id: task.parentTaskId,
      ...(task.url === undefined ? {} : { url: task.url }),
    },
    trigger_thread_context:
      event.occurredAt === undefined
        ? { status: "unavailable" }
        : {
            status: "deferred",
            kind: "task",
            task: { id: task.id },
            before: { created_at: event.occurredAt },
          },
  };
}

function buildChatEventData(
  event:
    | NormalizedOrbitChatMentionEvent
    | NormalizedOrbitChatThreadMessageEvent
    | NormalizedOrbitChatChoiceEvent,
  deliveryId: string,
  connectionId: string | null,
): OrbitChatEventData {
  const text = event.type === "chat_choice" ? event.choice.label : event.text;
  const body = event.type === "chat_mention" ? stripLeadingOrbitMention(event.text) : text;
  const hasThreadContext = event.type !== "chat_mention" || event.isThreadReply;
  return {
    event_type: event.type,
    delivery_id: deliveryId,
    connection_id: connectionId,
    workspace: { id: event.workspaceId },
    channel: { id: event.channelId },
    author: event.author,
    ...(event.type === "chat_choice"
      ? {
          choice: {
            label: event.choice.label,
            index: event.choice.index,
            question_message: { ts: event.messageTs },
            user: event.choice.user,
          },
        }
      : {}),
    trigger_message: {
      ts: event.messageTs,
      thread_ts: event.threadTs,
      text,
      body,
      author: event.author,
      created_at: event.occurredAt ?? chatTsToIso(event.messageTs) ?? null,
    },
    trigger_thread_context: hasThreadContext
      ? {
          status: "deferred",
          kind: "chat",
          channel: { id: event.channelId },
          thread: { ts: event.threadTs },
          before: { ts: event.messageTs },
        }
      : { status: "not_applicable" },
  };
}

function promptForEvent(event: NormalizedOrbitEvent): string {
  if (event.type === "task") {
    const title = event.task.title ?? "";
    const description = event.task.description ?? "";
    if (title.length === 0) return description;
    if (description.length === 0) return title;
    return `${title}\n\n${description}`;
  }
  if (event.type === "chat_choice") return event.choice.label;
  if (event.type === "chat_mention") return stripLeadingOrbitMention(event.text);
  return event.text;
}

function taskRootMessage(task: OrbitTaskEventData["task"]): OrbitContextMessage {
  const title = task.title ?? "";
  const description = task.description ?? "";
  let content = title;
  if (title.length === 0) {
    content = description;
  } else if (description.length > 0) {
    content = `${title}\n\n${description}`;
  }
  return { id: task.id, content, author: null, created_at: null };
}

function taskCommentMessage(comment: OrbitTaskComment): OrbitContextMessage {
  return {
    id: comment.id,
    content: comment.body,
    author: comment.author,
    created_at: comment.createdAt,
  };
}

function chatContextMessage(message: OrbitChatMessage): OrbitContextMessage {
  const hasAuthor = message.userId !== null || message.username !== null || message.botId !== null;
  return {
    id: message.ts,
    content: message.text,
    author: hasAuthor
      ? {
          id: message.userId ?? message.botId ?? "unknown",
          ...(message.username === null ? {} : { name: message.username }),
          ...(message.botId === null ? {} : { bot: true }),
        }
      : null,
    created_at: chatTsToIso(message.ts) ?? null,
  };
}

function compareTaskComments(left: OrbitTaskComment, right: OrbitTaskComment): number {
  const delta = Date.parse(left.createdAt) - Date.parse(right.createdAt);
  return delta === 0 ? left.id.localeCompare(right.id) : delta;
}

function compareChatTs(left: string, right: string): number {
  const leftMatch = /^(\d+)(?:\.(\d+))?$/u.exec(left);
  const rightMatch = /^(\d+)(?:\.(\d+))?$/u.exec(right);
  if (leftMatch === null || rightMatch === null) return left.localeCompare(right);
  const leftSec = BigInt(leftMatch[1]!);
  const rightSec = BigInt(rightMatch[1]!);
  if (leftSec !== rightSec) return leftSec < rightSec ? -1 : 1;
  const leftFrac = leftMatch[2] ?? "";
  const rightFrac = rightMatch[2] ?? "";
  const width = Math.max(leftFrac.length, rightFrac.length);
  if (width === 0) return 0;
  const leftPadded = BigInt(leftFrac.padEnd(width, "0"));
  const rightPadded = BigInt(rightFrac.padEnd(width, "0"));
  if (leftPadded === rightPadded) return 0;
  return leftPadded < rightPadded ? -1 : 1;
}

function chatTsToIso(ts: string): string | undefined {
  if (!/^\d+(?:\.\d+)?$/u.test(ts)) return undefined;
  const seconds = Number(ts);
  return Number.isFinite(seconds) ? new Date(seconds * 1_000).toISOString() : undefined;
}
