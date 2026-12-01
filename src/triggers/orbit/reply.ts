import { z } from "zod";
import { withExecutionLink } from "../../agent-executions/reply-link.js";
import {
  choiceButtonId,
  readChoiceOptions,
  type ConversationChoices,
} from "../../conversation-choices/index.js";
import type { OutputExecutor } from "../../execution-capabilities/outputs.js";
import {
  buildOrbitChoiceBlocks,
  type OrbitApiClient,
  type OrbitChatButton,
} from "../../providers/orbit/client.js";
import { orbitChatConversationKey } from "./events.js";

/** Orbit chat webhooks cap message text at 4000 characters; split safely below that limit. */
const MAX_ORBIT_CHAT_MESSAGE_LENGTH = 3_850;

const OrbitReplyArgsSchema = z.object({ content: z.string().min(1) }).loose();

const OrbitTaskOutputContextSchema = z.object({
  provider: z.literal("orbit"),
  kind: z.literal("task"),
  connectionId: z.string().nullable().optional(),
  workspaceId: z.string().min(1),
  projectId: z.string().min(1),
  taskId: z.string().min(1),
});

const OrbitChatOutputContextSchema = z.object({
  provider: z.literal("orbit"),
  kind: z.literal("chat"),
  connectionId: z.string().nullable().optional(),
  workspaceId: z.string().min(1),
  channelId: z.string().min(1),
  threadTs: z.string().min(1),
  messageTs: z.string().min(1),
});

const OrbitReplyOutputContextSchema = z.discriminatedUnion("kind", [
  OrbitTaskOutputContextSchema,
  OrbitChatOutputContextSchema,
]);

export interface CreateOrbitReplyExecutorOptions {
  client: Pick<OrbitApiClient, "createTaskComment" | "uploadCommentAttachment" | "postChatMessage">;
  choices?: ConversationChoices;
}

export function createOrbitReplyExecutor(options: CreateOrbitReplyExecutorOptions): OutputExecutor {
  return async function executeOrbitReply(input) {
    const args = OrbitReplyArgsSchema.parse(input.args);
    const context = OrbitReplyOutputContextSchema.parse(input.outputContext);
    if (context.kind === "task") {
      const comment = await options.client.createTaskComment({
        workspaceId: context.workspaceId,
        taskId: context.taskId,
        body: withExecutionLink(args.content, input.openInPaseoUrl),
      });
      for (const file of input.files ?? []) {
        await options.client.uploadCommentAttachment({
          workspaceId: context.workspaceId,
          taskId: context.taskId,
          commentId: comment.id,
          name: file.name,
          mimeType: file.mimeType,
          bytes: file.bytes,
        });
      }
      return;
    }

    const choiceOptions = readChoiceOptions(input.args);
    if (choiceOptions !== undefined && options.choices === undefined) {
      throw new Error("choices unavailable");
    }
    const choiceSet =
      choiceOptions === undefined
        ? undefined
        : await options.choices!.create({
            agentExecutionId: input.agentExecutionId,
            provider: "orbit",
            ...(context.connectionId === undefined ? {} : { connectionId: context.connectionId }),
            conversationKey: orbitChatConversationKey(
              context.workspaceId,
              context.channelId,
              context.threadTs,
            ),
            options: choiceOptions,
          });

    const buttons: OrbitChatButton[] =
      choiceSet === undefined
        ? []
        : choiceSet.options.map((option, index) => {
            const id = choiceButtonId(choiceSet.id, index);
            const style = mapChoiceStyle(option.style);
            return {
              text: option.label,
              actionId: id,
              value: id,
              ...(style === undefined ? {} : { style }),
            };
          });

    const linkedContent = withExecutionLink(args.content, input.openInPaseoUrl);
    const chunks = splitChatMessage(linkedContent);
    for (const [index, chunk] of chunks.entries()) {
      const isLast = index === chunks.length - 1;
      const blocks =
        isLast && buttons.length > 0 ? buildOrbitChoiceBlocks(chunk, buttons) : undefined;
      await options.client.postChatMessage({
        workspaceId: context.workspaceId,
        text: chunk,
        threadTs: context.threadTs,
        ...(blocks === undefined ? {} : { blocks }),
      });
    }

    if (choiceSet !== undefined) {
      await options.choices!.attachMessage(choiceSet.id, {
        workspaceId: context.workspaceId,
        channelId: context.channelId,
        threadTs: context.threadTs,
      });
    }
  };
}

function mapChoiceStyle(
  style: "primary" | "success" | "danger" | undefined,
): "primary" | "danger" | undefined {
  if (style === "danger") return "danger";
  if (style === "primary" || style === "success") return "primary";
  return undefined;
}

function splitChatMessage(content: string): string[] {
  const chunks: string[] = [];
  let rest = content;
  while (rest.length > MAX_ORBIT_CHAT_MESSAGE_LENGTH) {
    const window = rest.slice(0, MAX_ORBIT_CHAT_MESSAGE_LENGTH);
    const cut = findSplitOffset(window);
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  chunks.push(rest);
  return chunks;
}

function findSplitOffset(window: string): number {
  const minCut = Math.floor(MAX_ORBIT_CHAT_MESSAGE_LENGTH / 2);
  const paragraph = window.lastIndexOf("\n\n");
  if (paragraph > minCut) return paragraph;
  const line = window.lastIndexOf("\n");
  if (line > minCut) return line;
  const space = window.lastIndexOf(" ");
  if (space > minCut) return space;
  return MAX_ORBIT_CHAT_MESSAGE_LENGTH;
}
