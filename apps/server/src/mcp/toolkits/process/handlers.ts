// oxlint-disable-next-line effecttsgo/node-builtin-import -- resolves process cwd against the workspace path.
import * as NodePath from "node:path";

import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BackgroundProcessService from "../../../process/BackgroundProcessService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { ProcessToolkit } from "./tools.ts";

function mapProcessError(
  error: BackgroundProcessService.BackgroundProcessError,
): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({
    code:
      error.code === "not_found" || error.code === "invalid_request" || error.code === "not_running"
        ? "invalid_request"
        : "orchestration_error",
    message: error.message,
  });
}

function stripThreadId<T extends { readonly threadId: unknown }>(value: T): Omit<T, "threadId"> {
  const { threadId: _threadId, ...rest } = value;
  return rest;
}

const handlers = {
  t3_process_start: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      const scope = yield* McpInvocationContext.requireThreadScope(
        caller.scope,
        "t3_process_start",
      );
      if (caller.limits.interactionMode === "plan") {
        return yield* new OrchestratorMcpFailure({
          code: "interaction_mode_escalation_denied",
          message: "Plan mode cannot start background processes.",
        });
      }
      const thread = yield* caller.threads
        .getThreadShell(scope.thread.threadId)
        .pipe(Effect.mapError(unavailable));
      if (thread === null || thread.deletedAt !== null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Calling thread was not found.",
        });
      }
      const projects = yield* ProjectService.ProjectService;
      const project = yield* projects.getShell(thread.projectId).pipe(Effect.mapError(unavailable));
      const baseCwd =
        thread.worktreePath ??
        (Option.isSome(project) ? project.value.workspaceRoot : process.cwd());
      const cwd =
        input.cwd === undefined || input.cwd.trim() === ""
          ? baseCwd
          : NodePath.resolve(baseCwd, input.cwd.trim());

      const service = yield* BackgroundProcessService.BackgroundProcessService;
      const summary = yield* service
        .start({
          threadId: scope.thread.threadId,
          projectId: thread.projectId,
          command: input.command,
          cwd,
          label: input.label,
          mode: input.mode,
          watchPattern: input.watchPattern,
          wakeOnExit: input.wakeOnExit,
          debounceMs: input.debounceMs,
          maxWakes: input.maxWakes,
        })
        .pipe(Effect.mapError(mapProcessError));
      return stripThreadId(summary);
    }),
  ),

  t3_process_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* McpInvocationContext.requireThreadScope(scope, "t3_process_read");
      const service = yield* BackgroundProcessService.BackgroundProcessService;
      const result = yield* service
        .read({
          threadId: caller.thread.threadId,
          processId: input.processId,
          maxChars: input.maxChars,
        })
        .pipe(Effect.mapError(mapProcessError));
      return stripThreadId(result);
    }),
  ),

  t3_process_write: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      const scope = yield* McpInvocationContext.requireThreadScope(
        caller.scope,
        "t3_process_write",
      );
      if (caller.limits.interactionMode === "plan") {
        return yield* new OrchestratorMcpFailure({
          code: "interaction_mode_escalation_denied",
          message: "Plan mode cannot write to background processes.",
        });
      }
      const service = yield* BackgroundProcessService.BackgroundProcessService;
      return yield* service
        .write({
          threadId: scope.thread.threadId,
          processId: input.processId,
          text: input.text,
          appendNewline: input.appendNewline,
        })
        .pipe(Effect.mapError(mapProcessError));
    }),
  ),

  t3_process_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* McpInvocationContext.requireThreadScope(scope, "t3_process_stop");
      const service = yield* BackgroundProcessService.BackgroundProcessService;
      const summary = yield* service
        .stop({
          threadId: caller.thread.threadId,
          processId: input.processId,
        })
        .pipe(Effect.mapError(mapProcessError));
      return stripThreadId(summary);
    }),
  ),

  t3_process_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* McpInvocationContext.requireThreadScope(scope, "t3_process_list");
      const service = yield* BackgroundProcessService.BackgroundProcessService;
      const list = yield* service.list(caller.thread.threadId);
      return { processes: list.map(stripThreadId) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ProcessToolkit.tools>;

/** MCP handler layer for thread-scoped background process tools. */
export const layer = McpToolAccess.toLayer(ProcessToolkit, handlers);
