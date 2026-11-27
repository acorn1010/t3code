import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as BackgroundProcessService from "../../../process/BackgroundProcessService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ProcessSummarySchema = Schema.Struct({
  processId: Schema.String,
  label: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  mode: BackgroundProcessService.BackgroundProcessMode,
  status: BackgroundProcessService.BackgroundProcessStatus,
  pid: Schema.NullOr(Schema.Number),
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.NullOr(Schema.String),
  wakeOnExit: Schema.Boolean,
  watchPattern: Schema.NullOr(Schema.String),
  wakeCount: Schema.Number,
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});

const readDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  BackgroundProcessService.BackgroundProcessService,
];

const startDependencies = [...readDependencies, ProjectService.ProjectService];

const ProcessStartTool = Tool.make("t3_process_start", {
  description:
    "Start a T3-owned background command, watcher, or daemon on this thread. Survives model, setting, and provider changes. Modes: 'task' wakes on exit, 'watch' wakes on matching lines (and exit), 'daemon' stays quiet until read.",
  parameters: Schema.Struct({
    command: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "Shell command to run.",
    }),
    cwd: Schema.optional(Schema.String).annotate({
      description: "Working directory, relative to the thread workspace or absolute.",
    }),
    label: Schema.optional(Schema.String).annotate({
      description: "Short label shown in process lists and wakes.",
    }),
    mode: Schema.optional(BackgroundProcessService.BackgroundProcessMode).annotate({
      description: "Default 'task'. Use 'watch' for event streams and 'daemon' for dev servers.",
    }),
    watchPattern: Schema.optional(Schema.String).annotate({
      description: "Regex on stdout/stderr lines that wakes this thread.",
    }),
    wakeOnExit: Schema.optional(Schema.Boolean).annotate({
      description:
        "Wake this thread when the process exits. Defaults true for task/watch, false for daemon.",
    }),
    debounceMs: Schema.optional(Schema.Number).annotate({
      description: "Batch watch wakes over this window in ms (100 to 60000, default 1000).",
    }),
    maxWakes: Schema.optional(Schema.Number).annotate({
      description: "Cap automatic watcher wakes (1 to 100, default 20).",
    }),
  }),
  success: ProcessSummarySchema,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: startDependencies,
})
  .annotate(Tool.Title, "Start a thread background process")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProcessReadTool = Tool.make("t3_process_read", {
  description: "Read status and recent output of a T3-owned background process on this thread.",
  parameters: Schema.Struct({
    processId: Schema.String.check(Schema.isMinLength(1)),
    maxChars: Schema.optional(Schema.Number).annotate({
      description: "Tail length in characters (default 8192, max 32768).",
    }),
  }),
  success: Schema.Struct({
    ...ProcessSummarySchema.fields,
    output: Schema.String,
    totalOutputChars: Schema.Number,
    truncated: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "Read a thread background process")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProcessWriteTool = Tool.make("t3_process_write", {
  description: "Send stdin text to a running T3-owned background process on this thread.",
  parameters: Schema.Struct({
    processId: Schema.String.check(Schema.isMinLength(1)),
    text: Schema.String,
    appendNewline: Schema.optional(Schema.Boolean).annotate({
      description: "Append a trailing newline. Defaults true.",
    }),
  }),
  success: Schema.Struct({
    processId: Schema.String,
    bytesWritten: Schema.Number,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "Write stdin to a background process")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProcessStopTool = Tool.make("t3_process_stop", {
  description: "Stop a T3-owned background process or watcher on this thread.",
  parameters: Schema.Struct({
    processId: Schema.String.check(Schema.isMinLength(1)),
  }),
  success: ProcessSummarySchema,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "Stop a thread background process")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProcessListTool = Tool.make("t3_process_list", {
  description: "List T3-owned background processes and watchers on this thread.",
  success: Schema.Struct({
    processes: Schema.Array(ProcessSummarySchema),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "List thread background processes")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

/** Toolkit for thread-scoped background processes and watchers that outlive provider restarts. */
export const ProcessToolkit = Toolkit.make(
  ProcessStartTool,
  ProcessReadTool,
  ProcessWriteTool,
  ProcessStopTool,
  ProcessListTool,
);
