import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  choiceClickNotice,
  choiceResolutionText,
  type ConversationChoices,
} from "../../conversation-choices/index.js";
import type { OrbitConnectionRecord, ProviderEventAcceptance } from "../../db/types.js";
import { reportFailure } from "../../failures/index.js";
import { readBoundedRequestBody } from "../../http/request-body.js";
import { logger } from "../../logger.js";
import type { OrbitApiClient } from "../../providers/orbit/client.js";
import { logProviderEventIntake } from "../audit.js";
import type { ProviderEventDropReasonCode } from "../drop-reason.js";
import type { TriggerHandler, TriggerSource } from "../index.js";
import {
  NormalizedOrbitChatChoiceEventSchema,
  normalizeOrbitChatEvent,
  normalizeOrbitTaskEvent,
  type NormalizedOrbitTaskEvent,
} from "./events.js";

const MAX_WEBHOOK_BYTES = 1_048_576;
const MAX_TIMESTAMP_SKEW_SECONDS = 300;

const OrbitChatEnvelopeTypeSchema = z.object({ type: z.string() }).loose();

const OrbitBlockActionsSchema = z
  .object({
    type: z.literal("block_actions"),
    api_app_id: z.string().min(1),
    team: z
      .object({ id: z.string().min(1) })
      .loose()
      .optional(),
    team_id: z.string().min(1).optional(),
    user: z
      .object({
        id: z.string().min(1),
        username: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
      })
      .loose(),
    channel: z.object({ id: z.string().min(1) }).loose(),
    message: z
      .object({
        ts: z.string().min(1),
        thread_ts: z.string().min(1).nullable().optional(),
        text: z.string().optional(),
      })
      .loose()
      .optional(),
    container: z
      .object({
        message_ts: z.string().min(1).optional(),
        thread_ts: z.string().min(1).nullable().optional(),
      })
      .loose()
      .optional(),
    actions: z
      .array(
        z
          .object({
            action_id: z.string().optional(),
            value: z.string().optional(),
            action_ts: z.string().optional(),
          })
          .loose(),
      )
      .min(1),
    response_url: z.string().url().optional(),
  })
  .loose();

type OrbitBlockActionPayload = z.infer<typeof OrbitBlockActionsSchema>;

export interface OrbitWebhookEndpoint extends TriggerSource {
  handle(request: Request): Promise<Response>;
}

export interface OrbitEventAcceptInput {
  workspaceId: string;
  projectId?: string;
  deliveryId: string;
  signatureHash: string;
  source: string;
  payload: unknown;
  receivedAt: Date;
  dropReason?: ProviderEventDropReasonCode;
}

interface OrbitEventAcceptor {
  accept(input: OrbitEventAcceptInput): Promise<ProviderEventAcceptance>;
}

export interface OrbitTaskWebhookSourceOptions extends OrbitEventAcceptor {
  signingSecret: string;
  now?: () => number;
  /** Used for loop prevention: events authored by Hub's own service account or token are ignored. */
  connectionForWorkspace?(
    workspaceId: string,
  ): Promise<Pick<OrbitConnectionRecord, "serviceAccountId" | "apiTokenId"> | undefined>;
}

export interface OrbitChatWebhookSourceOptions extends OrbitEventAcceptor {
  chatWebhookId: string;
  chatSigningSecret: string;
  now?: () => number;
  choices: ConversationChoices;
  api?: Pick<OrbitApiClient, "respondToChatAction">;
}

interface VerifiedOrbitTaskRequest {
  deliveryId: string;
  payload: unknown;
  signatureHash: string;
  receivedAt: Date;
}

interface VerifiedOrbitChatRequest {
  rawBody: Uint8Array;
  contentType: string;
  signatureHash: string;
  receivedAt: Date;
}

interface ParsedBlockAction {
  payload: OrbitBlockActionPayload;
  workspaceId: string;
  buttonId: string;
  user: { id: string; username: string };
}

/**
 * Verifies Orbit's Standard Webhooks signature (`webhook-id`, `webhook-timestamp`,
 * `webhook-signature` with space-separated `v1,<base64>` HMAC-SHA256 entries within 300s).
 */
export function verifyOrbitTaskWebhookSignature(
  secret: string,
  headers: Headers,
  rawBody: Uint8Array,
  nowMs = Date.now(),
): boolean {
  const webhookId = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatureHeader = headers.get("webhook-signature");
  if (
    webhookId === null ||
    webhookId.length === 0 ||
    timestamp === null ||
    signatureHeader === null ||
    signatureHeader.length === 0
  ) {
    return false;
  }
  if (!isTimestampWithinWindow(timestamp, nowMs)) return false;

  const strippedSecret = secret.replace(/^whsec_/u, "");
  if (strippedSecret.length === 0) return false;
  const key = Buffer.from(strippedSecret, "base64");
  if (key.length === 0) return false;

  const expected = createHmac("sha256", key)
    .update(`${webhookId}.${timestamp}.`)
    .update(rawBody)
    .digest();

  const entries = signatureHeader.trim().split(/\s+/u);
  for (const entry of entries) {
    if (!entry.startsWith("v1,")) continue;
    const candidate = entry.slice(3);
    if (candidate.length === 0 || !/^[A-Za-z0-9+/]+=*$/u.test(candidate)) continue;
    const actual = Buffer.from(candidate, "base64");
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies Orbit's Slack-compatible chat webhook signature (`v0=<hex>` HMAC-SHA256 of
 * `v0:${timestamp}:${rawBody}` within 300s).
 */
export function verifyOrbitChatSignature(
  secret: string,
  timestamp: string,
  rawBody: Uint8Array,
  signature: string,
  nowMs = Date.now(),
): boolean {
  if (!isTimestampWithinWindow(timestamp, nowMs) || !/^v0=[a-f0-9]{64}$/iu.test(signature)) {
    return false;
  }
  const expected = createHmac("sha256", secret)
    .update("v0:")
    .update(timestamp)
    .update(":")
    .update(rawBody)
    .digest();
  const actual = Buffer.from(signature.slice(3), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createOrbitTaskWebhookSource(
  options: OrbitTaskWebhookSourceOptions,
): OrbitWebhookEndpoint {
  const handlers = new Set<TriggerHandler>();
  return {
    async handle(request) {
      const verified = await verifyOrbitTaskRequest(request, options);
      if (verified instanceof Response) return verified;
      return handoffOrbitTaskEvent(verified, handlers, options);
    },
    async start(handler) {
      handlers.add(handler);
    },
    async stop() {
      handlers.clear();
    },
  };
}

export function createOrbitChatWebhookSource(
  options: OrbitChatWebhookSourceOptions,
): OrbitWebhookEndpoint {
  const handlers = new Set<TriggerHandler>();
  return {
    async handle(request) {
      const verified = await verifyOrbitChatRequest(request, options);
      if (verified instanceof Response) return verified;
      if (verified.contentType.includes("application/x-www-form-urlencoded")) {
        return handleOrbitChatBlockAction(verified, handlers, options);
      }
      return handleOrbitChatEventCallback(verified, handlers, options);
    },
    async start(handler) {
      handlers.add(handler);
    },
    async stop() {
      handlers.clear();
    },
  };
}

async function verifyOrbitTaskRequest(
  request: Request,
  options: Pick<OrbitTaskWebhookSourceOptions, "signingSecret" | "now">,
): Promise<VerifiedOrbitTaskRequest | Response> {
  const deliveryId = request.headers.get("webhook-id");
  const timestamp = request.headers.get("webhook-timestamp");
  const signature = request.headers.get("webhook-signature");
  if (deliveryId === null || timestamp === null || signature === null) {
    reportOrbitRejection("task_signature_headers_missing", 401, options.signingSecret);
    return new Response("Unauthorized", { status: 401 });
  }
  const body = await readBoundedRequestBody(request, MAX_WEBHOOK_BYTES);
  if (body instanceof Response) return body;
  const nowMs = options.now?.() ?? Date.now();
  if (!verifyOrbitTaskWebhookSignature(options.signingSecret, request.headers, body, nowMs)) {
    reportOrbitRejection(
      "task_signature_verification_failed",
      401,
      options.signingSecret,
      signature,
    );
    return new Response("Unauthorized", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch (error) {
    reportFailure(
      error,
      {
        operation: "orbit.task_webhook.parse",
        component: "triggers",
        provider: "orbit",
        status: 400,
      },
      { status: 400, scrubValues: [options.signingSecret] },
    );
    return Response.json({ error: "request body must be valid JSON" }, { status: 400 });
  }
  return {
    deliveryId,
    payload,
    signatureHash: createHash("sha256").update(signature).digest("hex"),
    receivedAt: new Date(nowMs),
  };
}

async function handoffOrbitTaskEvent(
  verified: VerifiedOrbitTaskRequest,
  handlers: ReadonlySet<TriggerHandler>,
  options: OrbitTaskWebhookSourceOptions,
): Promise<Response> {
  try {
    const event = normalizeOrbitTaskEvent(verified.payload);
    if (event === undefined) {
      logger.info({ deliveryId: verified.deliveryId }, "ignoring unsupported Orbit task event");
      return new Response("OK", { status: 200 });
    }
    if (await isTaskEventAuthoredByHub(event, options)) {
      logger.info({ deliveryId: verified.deliveryId }, "ignoring Orbit task event authored by Hub");
      return new Response("OK", { status: 200 });
    }
    await acceptAndDispatchOrbitEvent(
      {
        workspaceId: event.workspaceId,
        projectId: event.projectId,
        deliveryId: verified.deliveryId,
        signatureHash: verified.signatureHash,
        source: "orbit.task",
        payload: event,
        receivedAt: verified.receivedAt,
      },
      handlers,
      options,
    );
    return new Response("OK", { status: 200 });
  } catch (error) {
    reportFailure(
      error,
      {
        operation: "orbit.task_webhook.handoff",
        component: "triggers",
        provider: "orbit",
        status: 503,
      },
      {
        status: 503,
        scrubValues: [options.signingSecret],
        diagnostic: { deliveryId: verified.deliveryId },
      },
    );
    return Response.json({ error: "event_handoff_unavailable" }, { status: 503 });
  }
}

async function isTaskEventAuthoredByHub(
  event: NormalizedOrbitTaskEvent,
  options: Pick<OrbitTaskWebhookSourceOptions, "connectionForWorkspace">,
): Promise<boolean> {
  if (options.connectionForWorkspace === undefined) return false;
  const connection = await options.connectionForWorkspace(event.workspaceId);
  if (connection === undefined) return false;
  if (
    connection.serviceAccountId !== null &&
    event.actor.serviceAccountId === connection.serviceAccountId
  ) {
    return true;
  }
  return connection.apiTokenId.length > 0 && event.actor.apiTokenId === connection.apiTokenId;
}

async function verifyOrbitChatRequest(
  request: Request,
  options: Pick<OrbitChatWebhookSourceOptions, "chatSigningSecret" | "now">,
): Promise<VerifiedOrbitChatRequest | Response> {
  const timestamp =
    request.headers.get("x-orbit-request-timestamp") ??
    request.headers.get("x-slack-request-timestamp");
  const signature =
    request.headers.get("x-orbit-signature") ?? request.headers.get("x-slack-signature");
  if (timestamp === null || signature === null) {
    reportOrbitRejection("chat_signature_headers_missing", 401, options.chatSigningSecret);
    return new Response("Unauthorized", { status: 401 });
  }
  const rawBody = await readBoundedRequestBody(request, MAX_WEBHOOK_BYTES);
  if (rawBody instanceof Response) return rawBody;
  const nowMs = options.now?.() ?? Date.now();
  if (!verifyOrbitChatSignature(options.chatSigningSecret, timestamp, rawBody, signature, nowMs)) {
    reportOrbitRejection(
      "chat_signature_verification_failed",
      401,
      options.chatSigningSecret,
      signature,
    );
    return new Response("Unauthorized", { status: 401 });
  }
  return {
    rawBody,
    contentType: (request.headers.get("content-type") ?? "").toLowerCase(),
    signatureHash: createHash("sha256").update(signature).digest("hex"),
    receivedAt: new Date(nowMs),
  };
}

function parseBlockAction(
  rawBody: Uint8Array,
  options: Pick<OrbitChatWebhookSourceOptions, "chatWebhookId" | "chatSigningSecret">,
): ParsedBlockAction | Response {
  const rawPayload = decodeFormPayload(rawBody);
  if (rawPayload === undefined) {
    reportOrbitRejection("chat_invalid_block_action_form", 400, options.chatSigningSecret);
    return new Response("Bad Request", { status: 400 });
  }
  const parsed = OrbitBlockActionsSchema.safeParse(rawPayload);
  if (!parsed.success || parsed.data.api_app_id !== options.chatWebhookId) {
    reportOrbitRejection("chat_invalid_block_action", 400, options.chatSigningSecret);
    return new Response("Bad Request", { status: 400 });
  }
  const workspaceId = parsed.data.team?.id ?? parsed.data.team_id;
  if (workspaceId === undefined) {
    reportOrbitRejection("chat_missing_workspace_id", 400, options.chatSigningSecret);
    return new Response("Bad Request", { status: 400 });
  }
  const action = parsed.data.actions[0]!;
  const buttonId =
    action.value !== undefined && action.value.length > 0 ? action.value : (action.action_id ?? "");
  const user = {
    id: parsed.data.user.id,
    username: parsed.data.user.username ?? parsed.data.user.name ?? parsed.data.user.id,
  };
  return { payload: parsed.data, workspaceId, buttonId, user };
}

async function handleOrbitChatBlockAction(
  verified: VerifiedOrbitChatRequest,
  handlers: ReadonlySet<TriggerHandler>,
  options: OrbitChatWebhookSourceOptions,
): Promise<Response> {
  const parsed = parseBlockAction(verified.rawBody, options);
  if (parsed instanceof Response) return parsed;

  try {
    const click = await options.choices.select({
      provider: "orbit",
      buttonId: parsed.buttonId,
      user: parsed.user,
    });
    if (click.status !== "selected") {
      await sendChatActionResponse(options, parsed.workspaceId, parsed.payload.response_url, {
        response_type: "ephemeral",
        replace_original: false,
        text: choiceClickNotice(click),
      });
      return new Response("OK", { status: 200 });
    }

    const updatedText = buildResolvedActionText(
      parsed.payload.message?.text,
      choiceResolutionText(click.choice),
    );
    await sendChatActionResponse(options, parsed.workspaceId, parsed.payload.response_url, {
      replace_original: true,
      text: updatedText,
      blocks: [{ type: "markdown", text: updatedText }],
    });

    const deliveryId = `choice:${click.selection.choiceSetId}:${String(click.selection.index)}`;
    const choiceEvent = buildChatChoiceEvent(
      parsed,
      deliveryId,
      click.selection,
      verified.receivedAt,
    );
    await acceptAndDispatchOrbitEvent(
      {
        workspaceId: parsed.workspaceId,
        deliveryId,
        signatureHash: verified.signatureHash,
        source: "orbit.choice_selected",
        payload: choiceEvent,
        receivedAt: verified.receivedAt,
      },
      handlers,
      options,
    );
    return new Response("OK", { status: 200 });
  } catch (error) {
    reportFailure(
      error,
      {
        operation: "orbit.chat_webhook.block_action",
        component: "triggers",
        provider: "orbit",
        status: 503,
      },
      { status: 503, scrubValues: [options.chatSigningSecret] },
    );
    return Response.json({ error: "event_handoff_unavailable" }, { status: 503 });
  }
}

function buildResolvedActionText(originalText: string | undefined, resolvedLine: string): string {
  return originalText !== undefined && originalText.length > 0
    ? `${originalText}\n\n_${resolvedLine}_`
    : resolvedLine;
}

function buildChatChoiceEvent(
  parsed: ParsedBlockAction,
  deliveryId: string,
  selection: Extract<
    Awaited<ReturnType<ConversationChoices["select"]>>,
    { status: "selected" }
  >["selection"],
  receivedAt: Date,
) {
  const actionTs = parsed.payload.actions[0]?.action_ts;
  const messageTs =
    parsed.payload.message?.ts ??
    parsed.payload.container?.message_ts ??
    actionTs ??
    String(Math.floor(receivedAt.getTime() / 1_000));
  const threadTs =
    parsed.payload.message?.thread_ts ?? parsed.payload.container?.thread_ts ?? messageTs;
  return NormalizedOrbitChatChoiceEventSchema.parse({
    type: "chat_choice",
    id: deliveryId,
    workspaceId: parsed.workspaceId,
    webhookId: parsed.payload.api_app_id,
    channelId: parsed.payload.channel.id,
    messageTs,
    threadTs,
    author: parsed.user,
    choice: selection,
    occurredAt: receivedAt.toISOString(),
  });
}

async function handleOrbitChatEventCallback(
  verified: VerifiedOrbitChatRequest,
  handlers: ReadonlySet<TriggerHandler>,
  options: OrbitChatWebhookSourceOptions,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(verified.rawBody));
  } catch (error) {
    reportFailure(
      error,
      {
        operation: "orbit.chat_webhook.parse",
        component: "triggers",
        provider: "orbit",
        status: 400,
      },
      { status: 400, scrubValues: [options.chatSigningSecret] },
    );
    return Response.json({ error: "request body must be valid JSON" }, { status: 400 });
  }

  const envelope = OrbitChatEnvelopeTypeSchema.safeParse(payload);
  if (!envelope.success) {
    reportOrbitRejection("chat_invalid_envelope", 400, options.chatSigningSecret);
    return new Response("Bad Request", { status: 400 });
  }
  if (envelope.data.type !== "event_callback") {
    return new Response("OK", { status: 200 });
  }
  const appId = envelope.data["api_app_id"];
  if (typeof appId !== "string" || appId !== options.chatWebhookId) {
    reportOrbitRejection("chat_webhook_id_mismatch", 400, options.chatSigningSecret);
    return new Response("Bad Request", { status: 400 });
  }

  const event = normalizeOrbitChatEvent(payload);
  if (event === undefined) {
    return new Response("OK", { status: 200 });
  }

  const source = event.type === "chat_mention" ? "orbit.mention" : "orbit.thread_message";
  try {
    await acceptAndDispatchOrbitEvent(
      {
        workspaceId: event.workspaceId,
        deliveryId: event.id,
        signatureHash: verified.signatureHash,
        source,
        payload: event,
        receivedAt: verified.receivedAt,
      },
      handlers,
      options,
    );
    return new Response("OK", { status: 200 });
  } catch (error) {
    reportFailure(
      error,
      {
        operation: "orbit.chat_webhook.handoff",
        component: "triggers",
        provider: "orbit",
        status: 503,
      },
      {
        status: 503,
        scrubValues: [options.chatSigningSecret],
        diagnostic: { deliveryId: event.id },
      },
    );
    return Response.json({ error: "event_handoff_unavailable" }, { status: 503 });
  }
}

async function acceptAndDispatchOrbitEvent(
  input: OrbitEventAcceptInput,
  handlers: ReadonlySet<TriggerHandler>,
  acceptor: OrbitEventAcceptor,
): Promise<void> {
  const acceptance = await acceptor.accept({
    ...input,
    ...(handlers.size === 0 ? { dropReason: "configuration_unavailable" as const } : {}),
  });
  logProviderEventIntake({
    provider: "orbit",
    source: input.source,
    deliveryId: input.deliveryId,
    ...(input.projectId === undefined ? {} : { resourceId: input.projectId }),
    acceptance,
  });
  const events = acceptance.status === "accepted" ? acceptance.events : [];
  await Promise.all(
    events.flatMap((acceptedEvent) => Array.from(handlers, (handler) => handler(acceptedEvent))),
  );
}

async function sendChatActionResponse(
  options: Pick<OrbitChatWebhookSourceOptions, "api" | "chatSigningSecret">,
  workspaceId: string,
  responseUrl: string | undefined,
  body: Record<string, unknown>,
): Promise<void> {
  if (responseUrl === undefined || options.api === undefined) return;
  try {
    await options.api.respondToChatAction({ workspaceId, responseUrl, body });
  } catch (error) {
    reportFailure(
      error,
      { operation: "orbit.chat_action.respond", component: "triggers", provider: "orbit" },
      { scrubValues: [options.chatSigningSecret], diagnostic: { workspaceId } },
    );
  }
}

function decodeFormPayload(rawBody: Uint8Array): unknown {
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(rawBody);
    const payloadField = new URLSearchParams(decoded).get("payload");
    if (payloadField === null || payloadField.length === 0) return undefined;
    return JSON.parse(payloadField);
  } catch {
    return undefined;
  }
}

function isTimestampWithinWindow(timestamp: string, nowMs: number): boolean {
  if (!/^\d+$/u.test(timestamp)) return false;
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds)) return false;
  const nowSeconds = Math.floor(nowMs / 1_000);
  return Math.abs(nowSeconds - seconds) <= MAX_TIMESTAMP_SKEW_SECONDS;
}

function reportOrbitRejection(
  reason: string,
  status: number,
  secret: string,
  signature?: string,
): void {
  reportFailure(
    Object.assign(new Error("Orbit webhook request rejected"), { code: reason }),
    { operation: "orbit.webhook.verify", component: "triggers", provider: "orbit", status },
    {
      status,
      kind: status === 401 ? "authentication" : "validation",
      scrubValues: [secret, ...(signature === undefined ? [] : [signature])],
    },
  );
}
