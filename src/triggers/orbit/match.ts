import type {
  CompiledTriggerConfig as CompiledTrigger,
  TriggerFilter,
} from "../../config/index.js";
import { choiceBelongsToTrigger } from "../../conversation-choices/index.js";
import type {
  NormalizedOrbitChatChoiceEvent,
  NormalizedOrbitChatMentionEvent,
  NormalizedOrbitChatThreadMessageEvent,
  NormalizedOrbitEvent,
  NormalizedOrbitTask,
  NormalizedOrbitTaskEvent,
} from "./events.js";

type MatchedTriggerDefinition = Pick<CompiledTrigger, "name" | "on" | "filters">;

const TASK_ENTERED_SCOPE_EVENT = "orbit.task_entered_scope";
const TASK_ASSIGNED_EVENT = "orbit.task_assigned";
const CHAT_MENTION_EVENT = "orbit.mention";

interface TaskScopeCandidate {
  projectId: string | null;
  statusId: string | null;
  assigneeIds: readonly string[];
  labelIds: readonly string[];
}

export function matchOrbitTriggers(
  config: { triggers: readonly MatchedTriggerDefinition[] },
  event: NormalizedOrbitEvent,
  connectionId?: string | null,
): MatchedTriggerDefinition[] {
  return config.triggers.filter(
    (trigger) => acceptsEvent(trigger, event) && matchesTriggerFilter(trigger, event, connectionId),
  );
}

/** Whether any trigger in a configuration can take this kind of Orbit event at all. */
export function orbitEventHasTrigger(
  config: { triggers: readonly MatchedTriggerDefinition[] },
  event: NormalizedOrbitEvent,
): boolean {
  if (event.type === "task") {
    return config.triggers.some(
      (trigger) => trigger.on === TASK_ENTERED_SCOPE_EVENT || trigger.on === TASK_ASSIGNED_EVENT,
    );
  }
  return config.triggers.some((trigger) => acceptsEvent(trigger, event));
}

export function stripLeadingOrbitMention(text: string): string {
  return text.trimStart().replace(/^@[^\s]+\s*/u, "");
}

/**
 * The message the invocation parser reads: for a chat mention, strips the leading `@mention`
 * and any command `pattern` / `contains` marker at a boundary while preserving input-shaped
 * markers such as `env=prod`.
 */
export function readOrbitInvocationMessage(
  event: NormalizedOrbitEvent,
  filter: TriggerFilter | undefined,
): string {
  if (event.type === "task") return taskPrompt(event.task);
  if (event.type === "chat_choice") return event.choice.label;
  if (event.type === "chat_thread_message") return event.text;

  const pattern = readTextFilter(filter, "pattern");
  const contains = readTextFilter(filter, "contains");
  const source =
    pattern !== undefined && pattern.startsWith("@")
      ? event.text.trimStart()
      : stripLeadingOrbitMention(event.text);

  const consumedPatternEnd = consumeLeadingCommandMarker(source, pattern);
  if (pattern !== undefined && !pattern.includes("=") && consumedPatternEnd === undefined) {
    return source;
  }
  if (consumedPatternEnd !== undefined) {
    const overlappingContainsEnd = findOverlappingContainsEnd(source, contains, consumedPatternEnd);
    if (overlappingContainsEnd !== undefined) {
      return contains!.includes("=")
        ? source.slice(skipLeadingWhitespace(source, consumedPatternEnd))
        : source.slice(overlappingContainsEnd).trimStart();
    }

    const parserStart = skipLeadingWhitespace(source, consumedPatternEnd);
    const containsIndex = findBoundaryDelimitedMarker(source, contains, parserStart);
    return containsIndex === undefined
      ? source.slice(parserStart)
      : parserMessageAfterContains(source, containsIndex, contains!);
  }

  const containsIndex = findBoundaryDelimitedMarker(source, contains);
  if (containsIndex === undefined) return source;

  const parserMessage = parserMessageAfterContains(source, containsIndex, contains!);
  return isLeadingInputShapedPattern(source, pattern) && containsIndex > 0
    ? `${pattern} ${parserMessage}`
    : parserMessage;
}

export function matchesTaskScope(
  task: TaskScopeCandidate,
  filter: TriggerFilter | undefined,
  connectionId?: string | null,
): boolean {
  if (filter === undefined) return false;
  if (filter.connectionId !== undefined && filter.connectionId !== connectionId) return false;
  if (filter.project !== undefined && filter.project !== task.projectId) return false;
  if (
    filter.states !== undefined &&
    (task.statusId === null || !filter.states.includes(task.statusId))
  ) {
    return false;
  }
  if (
    filter.assignees !== undefined &&
    !task.assigneeIds.some((assigneeId) => filter.assignees!.includes(assigneeId))
  ) {
    return false;
  }
  if (
    filter.labels !== undefined &&
    !filter.labels.every((label) => task.labelIds.includes(label))
  ) {
    return false;
  }
  if (
    filter.exclude_labels !== undefined &&
    filter.exclude_labels.some((label) => task.labelIds.includes(label))
  ) {
    return false;
  }
  return true;
}

function acceptsEvent(trigger: MatchedTriggerDefinition, event: NormalizedOrbitEvent): boolean {
  if (event.type === "task") {
    if (event.movedOut || event.action === "deleted") return false;
    if (trigger.on === TASK_ENTERED_SCOPE_EVENT) {
      return event.action === "created" || event.action === "updated";
    }
    if (trigger.on === TASK_ASSIGNED_EVENT) {
      if (event.action === "created") return event.task.assigneeIds.length > 0;
      return event.action === "updated" && (event.changes.assignees?.added.length ?? 0) > 0;
    }
    return false;
  }
  if (event.type === "chat_mention") return trigger.on === CHAT_MENTION_EVENT;
  if (event.type === "chat_thread_message") {
    return trigger.on === CHAT_MENTION_EVENT && trigger.filters?.thread_messages === true;
  }
  return trigger.on.startsWith("orbit.") && choiceBelongsToTrigger(trigger.name, event.choice);
}

function matchesTriggerFilter(
  trigger: MatchedTriggerDefinition,
  event: NormalizedOrbitEvent,
  connectionId?: string | null,
): boolean {
  if (event.type === "task") {
    return matchesTaskTriggerFilter(trigger, event, connectionId);
  }
  return matchesChatTriggerFilter(event, trigger.filters, connectionId);
}

function matchesTaskTriggerFilter(
  trigger: MatchedTriggerDefinition,
  event: NormalizedOrbitTaskEvent,
  connectionId?: string | null,
): boolean {
  if (trigger.on === TASK_ENTERED_SCOPE_EVENT) {
    return (
      enteredConfiguredTaskScope(event, trigger.filters, connectionId) &&
      matchesTaskActorIfPresent(event, trigger.filters?.from_users)
    );
  }
  return (
    matchesTaskScope(event.task, trigger.filters, connectionId) &&
    matchesTaskActor(event, trigger.filters?.from_users)
  );
}

function enteredConfiguredTaskScope(
  event: NormalizedOrbitTaskEvent,
  filter: TriggerFilter | undefined,
  connectionId?: string | null,
): boolean {
  if (!matchesTaskScope(event.task, filter, connectionId)) return false;
  if (event.action === "created") return true;
  if (event.action !== "updated") return false;
  const before = reconstructBeforeTask(event);
  return !matchesTaskScope(before, filter, connectionId);
}

function reconstructBeforeTask(event: NormalizedOrbitTaskEvent): TaskScopeCandidate {
  const { task, changes } = event;
  const projectId = changes.project === undefined ? task.projectId : changes.project.from;
  let statusId = task.statusId;
  if (changes.status === true) {
    statusId = null;
  } else if (changes.status !== undefined) {
    statusId = changes.status.from;
  }
  const assigneeIds =
    changes.assignees === undefined
      ? task.assigneeIds
      : revertIdSetChange(task.assigneeIds, changes.assignees);
  const labelIds =
    changes.labels === undefined ? task.labelIds : revertIdSetChange(task.labelIds, changes.labels);
  return { projectId, statusId, assigneeIds, labelIds };
}

function revertIdSetChange(
  after: readonly string[],
  change: { added: readonly string[]; removed: readonly string[] },
): string[] {
  const added = new Set(change.added);
  const previous = after.filter((id) => !added.has(id));
  const seen = new Set(previous);
  for (const removedId of change.removed) {
    if (!seen.has(removedId)) {
      seen.add(removedId);
      previous.push(removedId);
    }
  }
  return previous;
}

function matchesTaskActorIfPresent(
  event: NormalizedOrbitTaskEvent,
  allowed: readonly string[] | undefined,
): boolean {
  return allowed === undefined || allowed.length === 0 || matchesTaskActor(event, allowed);
}

function matchesTaskActor(
  event: NormalizedOrbitTaskEvent,
  allowed: readonly string[] | undefined,
): boolean {
  if (allowed === undefined || allowed.length === 0) return false;
  if (allowed.includes("*")) return true;
  if (event.actor.userId !== null && allowed.includes(event.actor.userId)) return true;
  if (event.actor.serviceAccountId !== null && allowed.includes(event.actor.serviceAccountId)) {
    return true;
  }
  return false;
}

function matchesChatTriggerFilter(
  event:
    | NormalizedOrbitChatMentionEvent
    | NormalizedOrbitChatThreadMessageEvent
    | NormalizedOrbitChatChoiceEvent,
  filter: TriggerFilter | undefined,
  connectionId?: string | null,
): boolean {
  if (filter === undefined) return false;
  if (filter.connectionId !== undefined && filter.connectionId !== connectionId) return false;
  const channels = filter.channels?.filter((channel) => channel.length > 0);
  if (channels !== undefined && channels.length > 0 && !channels.includes(event.channelId)) {
    return false;
  }
  if (filter.from_users === undefined || filter.from_users.length === 0) return false;
  const actorAllowed =
    filter.from_users.includes("*") ||
    filter.from_users.includes(event.author.id) ||
    filter.from_users.includes(event.author.username);
  if (!actorAllowed) return false;

  if (event.type === "chat_mention") {
    return matchesChatMentionText(event, filter);
  }
  return true;
}

function matchesChatMentionText(
  event: NormalizedOrbitChatMentionEvent,
  filter: TriggerFilter,
): boolean {
  const pattern = readTextFilter(filter, "pattern");
  if (pattern !== undefined) {
    const candidate = pattern.startsWith("@")
      ? event.text.trimStart()
      : stripLeadingOrbitMention(event.text);
    if (!startsWithMarker(candidate, pattern)) return false;
  }
  const contains = readTextFilter(filter, "contains");
  return contains === undefined || event.text.includes(contains);
}

function taskPrompt(task: NormalizedOrbitTask): string {
  const title = task.title ?? "";
  const description = task.description ?? "";
  if (title.length === 0) return description;
  if (description.length === 0) return title;
  return `${title}\n\n${description}`;
}

function startsWithMarker(text: string, marker: string): boolean {
  return text.startsWith(marker) && hasTrailingMarkerBoundary(text, marker.length);
}

function consumeLeadingCommandMarker(
  message: string,
  marker: string | undefined,
): number | undefined {
  if (marker === undefined || marker.includes("=") || !message.startsWith(marker)) {
    return undefined;
  }
  return hasTrailingMarkerBoundary(message, marker.length) ? marker.length : undefined;
}

function findOverlappingContainsEnd(
  message: string,
  marker: string | undefined,
  consumedPatternEnd: number,
): number | undefined {
  const markerIndex = findBoundaryDelimitedMarker(message, marker);
  if (markerIndex === undefined || markerIndex >= consumedPatternEnd) return undefined;
  return Math.max(consumedPatternEnd, markerIndex + marker!.length);
}

function parserMessageAfterContains(message: string, markerIndex: number, marker: string): string {
  return marker.includes("=")
    ? message.slice(markerIndex)
    : message.slice(markerIndex + marker.length).trimStart();
}

function isLeadingInputShapedPattern(
  message: string,
  marker: string | undefined,
): marker is string {
  return (
    marker !== undefined &&
    marker.includes("=") &&
    message.startsWith(marker) &&
    hasTrailingMarkerBoundary(message, marker.length)
  );
}

function findBoundaryDelimitedMarker(
  message: string,
  marker: string | undefined,
  from = 0,
): number | undefined {
  if (marker === undefined) return undefined;
  let start = from;
  while (start < message.length) {
    const index = message.indexOf(marker, start);
    if (index === -1) return undefined;
    const before = message.at(index - 1);
    if (
      (index === 0 || (before !== undefined && /\s/u.test(before))) &&
      hasTrailingMarkerBoundary(message, index + marker.length)
    ) {
      return index;
    }
    start = index + marker.length;
  }
  return undefined;
}

function hasTrailingMarkerBoundary(message: string, end: number): boolean {
  const after = message.at(end);
  return after === undefined || /\s/u.test(after);
}

function skipLeadingWhitespace(message: string, from: number): number {
  let start = from;
  while (start < message.length && /\s/u.test(message[start]!)) start += 1;
  return start;
}

function readTextFilter(
  filter: TriggerFilter | undefined,
  key: "pattern" | "contains",
): string | undefined {
  const value = filter?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
