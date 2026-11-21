import type {
  OrchestrationV2ProviderTurn,
  ProviderThreadId,
  ProviderTurnId,
} from "@t3tools/contracts";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";

export type ContextUsageTone = "error" | "warning" | null;

/** Context window tone: warning from 80% used, error from 90%. */
export function contextUsageTone(usedPercent: number): ContextUsageTone {
  if (usedPercent >= 90) return "error";
  if (usedPercent >= 80) return "warning";
  return null;
}

export type OutputSpeed = {
  readonly outputTokens: number;
  readonly durationMs: number;
  /** False when a wait in the turn has no timing, so the time is the whole turn. */
  readonly waitsExcluded: boolean;
};

// Time the model spends waiting, not writing: tool runs, subagents and questions to the user.
const WAIT_ITEM_TYPES: ReadonlySet<ThreadStructureTurnItem["type"]> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "approval_request",
  "user_input_request",
  "secret_request",
  "link_request",
]);

type SpeedTurn = Pick<
  OrchestrationV2ProviderTurn,
  "id" | "providerThreadId" | "status" | "startedAt" | "completedAt" | "turnTokenUsage"
>;

type SpeedItem = {
  readonly item: {
    readonly type: ThreadStructureTurnItem["type"];
    readonly providerTurnId: ProviderTurnId | null;
    readonly startedAt: DateTime.Utc | null;
    readonly completedAt: DateTime.Utc | null;
    readonly deferredWork?: unknown;
  };
};

/**
 * Output tokens and model time of the newest finished turn that reported them. The time is the
 * turn's span less its tool runs and user waits. Collapsed or untimed waits fall back to the span.
 */
export function deriveLastOutputSpeed(
  turns: ReadonlyArray<SpeedTurn>,
  items: ReadonlyArray<SpeedItem>,
  providerThreadId: ProviderThreadId | null,
): OutputSpeed | null {
  let latest: { readonly turn: SpeedTurn; readonly start: number; readonly end: number } | null =
    null;
  for (const turn of turns) {
    const usage = turn.turnTokenUsage;
    if (
      (providerThreadId !== null && turn.providerThreadId !== providerThreadId) ||
      turn.status !== "completed" ||
      turn.startedAt === null ||
      turn.completedAt === null ||
      usage === undefined ||
      usage.localCommand === true ||
      !usage.outputTokens
    ) {
      continue;
    }
    const end = DateTime.toEpochMillis(turn.completedAt);
    if (latest === null || end >= latest.end) {
      latest = { turn, start: DateTime.toEpochMillis(turn.startedAt), end };
    }
  }
  if (latest === null) return null;
  const { turn, start, end } = latest;

  const waits: Array<readonly [number, number]> = [];
  let sawTurnItem = false;
  let waitsExcluded = true;
  for (const { item } of items) {
    if (item.providerTurnId !== turn.id) continue;
    sawTurnItem = true;
    // Collapsed work is not loaded, so its waits are unknown.
    if (item.deferredWork !== undefined) waitsExcluded = false;
    if (!WAIT_ITEM_TYPES.has(item.type)) continue;
    if (item.startedAt === null) {
      waitsExcluded = false;
      continue;
    }
    const waitStart = Math.max(start, DateTime.toEpochMillis(item.startedAt));
    const waitEnd = Math.min(
      end,
      item.completedAt === null ? end : DateTime.toEpochMillis(item.completedAt),
    );
    if (waitEnd > waitStart) waits.push([waitStart, waitEnd]);
  }
  if (!sawTurnItem) waitsExcluded = false;

  let waited = 0;
  let coveredUntil = start;
  for (const [waitStart, waitEnd] of waits.sort((a, b) => a[0] - b[0])) {
    const from = Math.max(waitStart, coveredUntil);
    if (waitEnd > from) {
      waited += waitEnd - from;
      coveredUntil = waitEnd;
    }
  }
  const durationMs = waitsExcluded ? end - start - waited : end - start;
  const outputTokens = turn.turnTokenUsage?.outputTokens ?? 0;
  return durationMs > 0 ? { outputTokens, durationMs, waitsExcluded } : null;
}
