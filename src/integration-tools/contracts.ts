import { z } from "zod";
import type { OutputToolSchema } from "../execution-capabilities/outputs.js";
import {
  discordId,
  orbitProjectId,
  slackChannelId,
  type AnyIntegrationAction,
  type IntegrationProvider,
} from "./grants.js";

export const slackThreadTs = z.string().regex(/^[0-9]+\.[0-9]{6}$/u);
const limit = z.number().int().min(1).max(100).optional();
const target = z
  .string()
  .min(1)
  .max(200)
  .describe(
    "Discord channel or thread ID, or a discord.com/channels URL including an optional message ID.",
  );

export const slackRead = z.strictObject({
  channel: slackChannelId,
  thread_ts: slackThreadTs.optional(),
  limit,
  cursor: z.string().max(300).optional(),
});
export const slackPost = z.strictObject({
  channel: slackChannelId,
  thread_ts: slackThreadTs.optional(),
  content: z.string().min(1).max(40000),
});
export const discordRead = z.strictObject({
  target,
  message: discordId
    .optional()
    .describe("Message ID within target. Optional when the URL already identifies a message."),
  limit,
  before: discordId
    .optional()
    .describe("Use nextBefore from a previous page to read older messages."),
});
export const discordLatest = z.strictObject({
  channel: discordId.optional().describe("Restrict the scan to one granted channel or forum."),
  limit,
});
export const discordPost = z.strictObject({
  target,
  message: discordId
    .optional()
    .describe("Message ID within target. Optional when the URL already identifies a message."),
  content: z.string().min(1).max(2000),
  threadName: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Name for a contextual thread created on a text or announcement channel message."),
});

const orbitTaskRef = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe("Orbit task UUID or identifier such as ENG-12.");
const orbitPriority = z.enum(["none", "low", "medium", "high", "urgent"]);

export const orbitProjectMetadata = z.strictObject({
  project_id: orbitProjectId.describe("Granted Orbit project ID."),
});

export const orbitListTasks = z.strictObject({
  project_id: orbitProjectId.describe("Granted Orbit project ID to list tasks from."),
  status_id: z.string().trim().min(1).max(200).optional(),
  assignee_id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Workspace member user ID, or 'none' for unassigned tasks."),
  label_id: z.string().trim().min(1).max(200).optional(),
  priority: orbitPriority.optional(),
  parent_task_id: orbitTaskRef.optional(),
  q: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe("Search text in title, description, or identifier."),
  sort: z
    .enum(["created_at", "updated_at", "priority", "due_date", "title", "estimate"])
    .optional(),
  order: z.enum(["desc", "asc"]).optional(),
  limit,
  cursor: z.string().max(300).optional(),
});

export const orbitGetTask = z.strictObject({
  task: orbitTaskRef,
  include_comments: z
    .boolean()
    .optional()
    .describe("Include recent comments on the task (defaults to true)."),
});

export const orbitCreateTask = z.strictObject({
  project_id: orbitProjectId.describe("Granted Orbit project ID."),
  title: z.string().trim().min(1).max(500),
  status_id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Workflow status ID in this project. Defaults to the project's first unstarted status.",
    ),
  description: z.string().max(50_000).optional().describe("Markdown description."),
  priority: orbitPriority.optional(),
  assignee_ids: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  label_ids: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  parent_task_id: orbitTaskRef.optional(),
  due_start_at: z.string().datetime().optional(),
  due_at: z.string().datetime().optional(),
  estimate: z.number().min(0).max(1000).optional(),
});

export const orbitUpdateTask = z.strictObject({
  task: orbitTaskRef,
  expected_version: z
    .number()
    .int()
    .optional()
    .describe(
      "Current task version for optimistic concurrency. Omit to use the latest read version.",
    ),
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().max(50_000).nullable().optional(),
  status_id: z.string().trim().min(1).max(200).optional(),
  priority: orbitPriority.optional(),
  assignee_ids: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  label_ids: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  parent_task_id: orbitTaskRef.nullable().optional(),
  due_start_at: z.string().datetime().nullable().optional(),
  due_at: z.string().datetime().nullable().optional(),
  estimate: z.number().min(0).max(1000).nullable().optional(),
});

export const orbitCommentTask = z.strictObject({
  task: orbitTaskRef,
  body: z.string().trim().min(1).max(50_000).describe("Markdown comment body."),
});

export const orbitPostChat = z.strictObject({
  text: z.string().trim().min(1).max(4000).describe("Markdown message to send to Orbit chat."),
  thread_ts: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional parent message timestamp to reply inside a thread."),
});

function tool(
  name: string,
  provider: IntegrationProvider,
  action: AnyIntegrationAction,
  description: string,
  schema: z.ZodObject,
) {
  // Zod emits an object JSON Schema for every ZodObject, including its nested JSON schema nodes.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
  const inputSchema = z.toJSONSchema(schema) as OutputToolSchema;
  return { provider, action, schema, definition: { name, description, inputSchema } };
}

const empty = z.strictObject({});
export const integrationTools = [
  tool(
    "slack_list_channels",
    "slack",
    "read",
    "List the Slack channel IDs granted to this execution.",
    empty,
  ),
  tool(
    "slack_read",
    "slack",
    "read",
    "Read a Slack channel or thread. Use nextCursor to read the next page.",
    slackRead,
  ),
  tool(
    "slack_post",
    "slack",
    "post",
    "Send a Slack message to the channel, or reply to its thread_ts.",
    slackPost,
  ),
  tool(
    "discord_list_channels",
    "discord",
    "read",
    "List the granted Discord channels and forums.",
    empty,
  ),
  tool(
    "discord_read",
    "discord",
    "read",
    "Read a Discord channel, forum, thread or exact message with its thread. For more history, call again with nextBefore.",
    discordRead,
  ),
  tool(
    "discord_latest",
    "discord",
    "read",
    "Scan recent messages from granted Discord channels and forums, including active and recently archived threads. scannedChannels identifies channels that were fully scanned and unavailableChannels identifies channels the bot cannot access. timedOut indicates an incomplete scan.",
    discordLatest,
  ),
  tool(
    "discord_post",
    "discord",
    "post",
    "Send a Discord message, reply to a message in a thread, or open or reuse a contextual thread on a channel message.",
    discordPost,
  ),
  tool(
    "orbit_list_projects",
    "orbit",
    "read",
    "List the Orbit projects granted to this execution and the workspace members available for assignment.",
    empty,
  ),
  tool(
    "orbit_list_project_metadata",
    "orbit",
    "read",
    "List workflow statuses, labels, and workspace members for a granted Orbit project.",
    orbitProjectMetadata,
  ),
  tool(
    "orbit_list_tasks",
    "orbit",
    "read",
    "List or search tasks within a granted Orbit project. Pass next_cursor as cursor to read the next page.",
    orbitListTasks,
  ),
  tool(
    "orbit_get_task",
    "orbit",
    "read",
    "Read a single Orbit task (by UUID or identifier like ENG-12) and optionally its recent comments.",
    orbitGetTask,
  ),
  tool(
    "orbit_create_task",
    "orbit",
    "write",
    "Create a new task or subtask in a granted Orbit project.",
    orbitCreateTask,
  ),
  tool(
    "orbit_update_task",
    "orbit",
    "write",
    "Update an existing Orbit task in a granted project (status, assignees, labels, priority, title, description, parent, due dates, or estimate).",
    orbitUpdateTask,
  ),
  tool(
    "orbit_comment_task",
    "orbit",
    "write",
    "Post a Markdown comment on an Orbit task in a granted project.",
    orbitCommentTask,
  ),
  tool(
    "orbit_post_chat",
    "orbit",
    "post_chat",
    "Post a Markdown message to the connected Orbit workspace's configured chat channel, or reply to a thread_ts.",
    orbitPostChat,
  ),
] as const;
