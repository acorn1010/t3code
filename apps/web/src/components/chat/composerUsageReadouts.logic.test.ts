import { ProviderThreadId, ProviderTurnId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { contextUsageTone, deriveLastOutputSpeed } from "./composerUsageReadouts.logic";

const thread = ProviderThreadId.make("provider-thread-1");
const at = (seconds: number) => DateTime.makeUnsafe(Date.UTC(2026, 10, 21, 12, 0, seconds));

function turn(id: string, startSecond: number, endSecond: number, outputTokens: number | null) {
  return {
    id: ProviderTurnId.make(id),
    providerThreadId: thread,
    status: "completed" as const,
    startedAt: at(startSecond),
    completedAt: at(endSecond),
    ...(outputTokens === null
      ? {}
      : {
          turnTokenUsage: {
            usageScope: "main_agent" as const,
            usageStatus: "complete" as const,
            hasSubagents: false,
            inputTokens: 1_000,
            outputTokens,
          },
        }),
  };
}

function item(
  type: "assistant_message" | "command_execution" | "approval_request",
  turnId: string,
  startSecond: number | null,
  endSecond: number | null,
) {
  return {
    item: {
      type,
      providerTurnId: ProviderTurnId.make(turnId),
      startedAt: startSecond === null ? null : at(startSecond),
      completedAt: endSecond === null ? null : at(endSecond),
    },
  };
}

describe("deriveLastOutputSpeed", () => {
  it("leaves out tool runs and approval waits, counting overlaps once", () => {
    const speed = deriveLastOutputSpeed(
      [turn("t1", 0, 30, 400)],
      [
        item("assistant_message", "t1", 0, 2),
        item("command_execution", "t1", 4, 14),
        item("approval_request", "t1", 10, 20),
      ],
      thread,
    );
    // 30s turn less the 4s..20s wait leaves 14s of model output.
    expect(speed).toEqual({ outputTokens: 400, durationMs: 14_000, waitsExcluded: true });
  });

  it("uses the whole turn when a wait has no timing", () => {
    const speed = deriveLastOutputSpeed(
      [turn("t1", 0, 10, 100)],
      [item("assistant_message", "t1", 0, 2), item("command_execution", "t1", null, null)],
      thread,
    );
    expect(speed).toEqual({ outputTokens: 100, durationMs: 10_000, waitsExcluded: false });
  });

  it("reads the newest turn that has output tokens", () => {
    const speed = deriveLastOutputSpeed(
      [turn("t1", 0, 10, 100), turn("t2", 20, 25, 250), turn("t3", 30, 40, null)],
      [item("assistant_message", "t2", 20, 25)],
      thread,
    );
    expect(speed).toEqual({ outputTokens: 250, durationMs: 5_000, waitsExcluded: true });
  });

  it("is null without usage data", () => {
    expect(deriveLastOutputSpeed([turn("t1", 0, 10, null)], [], thread)).toBeNull();
    expect(deriveLastOutputSpeed([turn("t1", 0, 10, 0)], [], thread)).toBeNull();
  });
});

describe("contextUsageTone", () => {
  it("warns at 80% and errors at 90%", () => {
    expect([79, 80, 89, 90].map(contextUsageTone)).toEqual([null, "warning", "warning", "error"]);
  });
});
