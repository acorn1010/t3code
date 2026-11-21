import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { pickNextThreadNeedingYou } from "./nextThreadNeedingYou.logic";

const environmentId = EnvironmentId.make("environment-local");

function thread(
  id: string,
  minute: number,
  needs: "approval" | "input" | "request" | "subagent" | null = null,
) {
  const at = `2026-03-09T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return {
    environmentId,
    id: ThreadId.make(id),
    createdAt: at,
    updatedAt: at,
    latestUserMessageAt: at,
    runtime: null,
    hasPendingApprovals: needs === "approval",
    hasPendingUserInput: needs === "input",
    pendingSubagentRequest: needs === "subagent" ? ("approval" as const) : null,
    pendingGuestMessageCount: needs === "request" ? 1 : 0,
  };
}

const keyOf = (id: string) => scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));

describe("pickNextThreadNeedingYou", () => {
  // Most recent first: newest, approval, done, input, request, subagent.
  const threads = [
    thread("subagent", 1, "subagent"),
    thread("request", 2, "request"),
    thread("input", 3, "input"),
    thread("done", 4),
    thread("approval", 5, "approval"),
    thread("newest", 6),
  ];
  const pick = (current: string | null) =>
    pickNextThreadNeedingYou(threads, current === null ? null : keyOf(current))?.id ?? null;

  it("picks the next waiting thread after the open one, most recent first", () => {
    expect(pick("newest")).toBe("approval");
    expect(pick("approval")).toBe("input");
    expect(pick("done")).toBe("input");
    expect(pick("input")).toBe("request");
    expect(pick("request")).toBe("subagent");
  });

  it("wraps to the top after the last thread", () => {
    expect(pick("subagent")).toBe("approval");
  });

  it("starts from the top when no thread is open or the open one is not listed", () => {
    expect(pick(null)).toBe("approval");
    expect(pick("draft-route")).toBe("approval");
  });

  it("returns the open thread when it is the only one waiting, and null when none waits", () => {
    const one = [thread("done", 1), thread("approval", 2, "approval")];
    expect(pickNextThreadNeedingYou(one, keyOf("approval"))?.id).toBe("approval");
    expect(pickNextThreadNeedingYou([thread("done", 1)], keyOf("done"))).toBeNull();
    expect(pickNextThreadNeedingYou([], null)).toBeNull();
  });
});
