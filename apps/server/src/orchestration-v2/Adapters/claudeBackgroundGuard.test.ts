import { describe, expect, it } from "@effect/vitest";
import type { PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";

import {
  CLAUDE_DISALLOWED_BACKGROUND_TOOLS,
  evaluateClaudeBackgroundGuard,
  mergeClaudeDisallowedTools,
} from "./claudeBackgroundGuard.ts";

function preToolUseInput(toolName: string, toolInput: unknown): PreToolUseHookInput {
  return {
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "toolu_test",
    session_id: "session_test",
    transcript_path: "/tmp/transcript.jsonl",
    cwd: "/workspace",
  };
}

describe("claudeBackgroundGuard", () => {
  it("disables Monitor and denies Monitor tool calls", () => {
    expect(CLAUDE_DISALLOWED_BACKGROUND_TOOLS).toContain("Monitor");
    const result = evaluateClaudeBackgroundGuard(
      preToolUseInput("Monitor", { command: "tail -f app.log" }),
    );
    expect(result).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("t3_process_start"),
      },
    });
  });

  it("denies background Bash calls and allows foreground Bash calls", () => {
    const blocked = evaluateClaudeBackgroundGuard(
      preToolUseInput("Bash", { command: "npm run dev", run_in_background: true }),
    );
    expect(blocked).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("t3_process_start"),
      },
    });

    expect(evaluateClaudeBackgroundGuard(preToolUseInput("Bash", { command: "npm test" }))).toEqual(
      {},
    );
    expect(
      evaluateClaudeBackgroundGuard(
        preToolUseInput("Bash", { command: "npm test", run_in_background: false }),
      ),
    ).toEqual({});
  });

  it("denies background Agent and Task calls and allows foreground Agent calls", () => {
    for (const toolName of ["Agent", "Task"]) {
      const blocked = evaluateClaudeBackgroundGuard(
        preToolUseInput(toolName, { prompt: "check tests", run_in_background: true }),
      );
      expect(blocked).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: expect.stringContaining("delegate_task"),
        },
      });
    }

    expect(
      evaluateClaudeBackgroundGuard(
        preToolUseInput("Agent", { prompt: "check tests", run_in_background: false }),
      ),
    ).toEqual({});
  });

  it("merges disallowed tools without duplicates", () => {
    expect(mergeClaudeDisallowedTools(undefined, ["Monitor"])).toEqual(["Monitor"]);
    expect(mergeClaudeDisallowedTools(["WebSearch", "Monitor"], ["Monitor"])).toEqual([
      "WebSearch",
      "Monitor",
    ]);
  });
});
