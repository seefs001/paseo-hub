import { setTimeout as delay } from "node:timers/promises";
import type { Database, WorkflowStepRunRecord } from "../db/types.js";
import { buildRunJournal, type RunJournal } from "../workflows/journal.js";

export const MAX_MCP_WAIT_SECONDS = 55;
const POLL_INTERVAL_MS = 500;

export interface McpStepOutcome {
  stepId: string;
  status: WorkflowStepRunRecord["status"];
  output: unknown;
  failureReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface McpRunResult {
  triggerRunId: string;
  configuredTriggerName: string;
  status: RunJournal["status"];
  state: RunJournal["state"];
  completed: boolean;
  output: unknown;
  steps: readonly McpStepOutcome[];
  unconfirmedOutputs: RunJournal["unconfirmedOutputs"];
  entries: RunJournal["entries"];
}

/** Reads a trigger run's status, step outputs, and journal scoped to one organization. */
export async function readMcpRunResult(
  database: Pick<
    Database,
    "findTriggerRunById" | "listWorkflowStepRunsForTriggerRun" | "listTriggerRunEvents"
  >,
  organizationId: string,
  triggerRunId: string,
): Promise<McpRunResult | undefined> {
  const run = await database.findTriggerRunById(triggerRunId);
  if (run === undefined || run.organizationId !== organizationId) return undefined;
  const [steps, events] = await Promise.all([
    database.listWorkflowStepRunsForTriggerRun(run.id),
    database.listTriggerRunEvents(run.id),
  ]);
  const journal = buildRunJournal(run, steps, events);
  const stepOutcomes: McpStepOutcome[] = steps.map((step) => ({
    stepId: step.stepId,
    status: step.status,
    output: step.output ?? null,
    failureReason: step.failureReason,
    startedAt: step.startedAt?.toISOString() ?? null,
    completedAt: step.completedAt?.toISOString() ?? null,
  }));
  const finalOutput = selectFinalOutput(stepOutcomes);
  return {
    triggerRunId: journal.triggerRunId,
    configuredTriggerName: journal.configuredTriggerName,
    status: journal.status,
    state: journal.state,
    completed: journal.status !== "running",
    output: finalOutput,
    steps: stepOutcomes,
    unconfirmedOutputs: journal.unconfirmedOutputs,
    entries: journal.entries,
  };
}

/** Long-polls a run until it leaves `running` or the bounded wait window expires. */
export async function waitForMcpRun(
  database: Pick<
    Database,
    "findTriggerRunById" | "listWorkflowStepRunsForTriggerRun" | "listTriggerRunEvents"
  >,
  organizationId: string,
  triggerRunId: string,
  waitSeconds: number,
  signal?: AbortSignal,
): Promise<McpRunResult | undefined> {
  const boundedSeconds = clampWaitSeconds(waitSeconds);
  const deadline = Date.now() + boundedSeconds * 1000;
  let snapshot = await readMcpRunResult(database, organizationId, triggerRunId);
  while (snapshot !== undefined && !snapshot.completed && Date.now() < deadline) {
    if (signal?.aborted === true) break;
    const remainingMs = Math.max(0, deadline - Date.now());
    if (remainingMs === 0) break;
    await sleep(Math.min(POLL_INTERVAL_MS, remainingMs), signal);
    snapshot = await readMcpRunResult(database, organizationId, triggerRunId);
  }
  return snapshot;
}

export function clampWaitSeconds(value: number | undefined, fallback = 0): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(MAX_MCP_WAIT_SECONDS, Math.floor(value)));
}

function selectFinalOutput(steps: readonly McpStepOutcome[]): unknown {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step !== undefined && step.status === "succeeded" && step.output !== null) {
      return step.output;
    }
  }
  return null;
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return;
  try {
    await delay(ms, undefined, signal === undefined ? undefined : { signal });
  } catch {
    // Abort ends the wait window cleanly.
  }
}
