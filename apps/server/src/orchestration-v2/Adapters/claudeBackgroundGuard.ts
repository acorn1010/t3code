import type { HookCallback, HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";

/** Claude built-in tools disabled so background watchers live in T3 instead of the Claude process. */
export const CLAUDE_DISALLOWED_BACKGROUND_TOOLS: ReadonlyArray<string> = ["Monitor"];

/** Tool names matched by the PreToolUse guard hook. */
export const CLAUDE_BACKGROUND_GUARD_MATCHER = "Bash|Agent|Task|Monitor";

/**
 * Short prompt note pointing Claude to T3-owned background processes and delegated tasks.
 * Kept isolated here to minimize merge conflicts in ClaudeAdapterV2.ts.
 */
export const CLAUDE_T3_OWNED_BACKGROUND_INSTRUCTIONS = `
### Background processes, watchers, and subagents

Never run background commands or watchers inside Claude's shell (\`Bash\` with \`run_in_background: true\` and \`Monitor\` are disabled). Use \`t3_process_start\` (\`mode: "task" | "watch" | "daemon"\`), \`t3_process_read\`, \`t3_process_write\`, \`t3_process_stop\`, and \`t3_process_list\` instead so subprocesses and watchers keep running and waking this thread even if the user changes models, settings, or providers. For background or different-model subagents, always use \`delegate_task\` instead of a background \`Agent\`.
`;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function denyPreToolUse(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

/**
 * Evaluates a Claude PreToolUse event and blocks process-bound background work.
 *
 * Blocking background Bash, Monitor, and background Agent calls inside Claude
 * keeps the Claude CLI process free of long-lived children so model, setting,
 * and provider switches never collide with running background work.
 */
export function evaluateClaudeBackgroundGuard(input: HookInput): HookJSONOutput {
  if (input.hook_event_name !== "PreToolUse") {
    return {};
  }
  const toolName = input.tool_name;
  const toolInput = isRecord(input.tool_input) ? input.tool_input : undefined;

  if (toolName === "Monitor") {
    return denyPreToolUse(
      'Claude built-in Monitor is disabled in T3 Code because it dies when the model or settings change. Use the T3 MCP tool `t3_process_start` with `mode: "watch"` (load via ToolSearch if needed).',
    );
  }

  if (toolName === "Bash" && toolInput?.run_in_background === true) {
    return denyPreToolUse(
      'Background Bash is disabled in T3 Code because it blocks model and setting changes. Use the T3 MCP tool `t3_process_start` (`mode: "task"`, `"watch"`, or `"daemon"`) instead so it outlives model switches.',
    );
  }

  if ((toolName === "Agent" || toolName === "Task") && toolInput?.run_in_background === true) {
    return denyPreToolUse(
      "Background native Agent is disabled in T3 Code because it blocks model and setting changes. Use the T3 MCP tool `delegate_task` instead so the child runs in its own thread and can use any model.",
    );
  }

  return {};
}

/** Claude Agent SDK PreToolUse hook callback enforcing T3-owned background execution. */
export const claudeBackgroundGuardHook: HookCallback = (input) =>
  Promise.resolve(evaluateClaudeBackgroundGuard(input));

/** Merges extra disallowed tool names without duplicating entries. */
export function mergeClaudeDisallowedTools(
  existing: ReadonlyArray<string> | undefined,
  extra: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (existing === undefined || existing.length === 0) {
    return [...extra];
  }
  return Array.from(new Set([...existing, ...extra]));
}
