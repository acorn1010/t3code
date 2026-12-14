// oxlint-disable-next-line effecttsgo/node-builtin-import -- this service spawns and manages OS child processes.
import * as NodeChildProcess from "node:child_process";

import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

/** Maximum combined output retained per managed background process. */
const MAX_OUTPUT_BUFFER_CHARS = 64 * 1024;
/** Maximum characters included in a single read call. */
const MAX_READ_CHARS = 32 * 1024;
/** Default characters returned by read calls when maxChars is omitted. */
const DEFAULT_READ_CHARS = 8 * 1024;
/** Maximum characters of output included in a thread wake message. */
const MAX_WAKE_SNIPPET_CHARS = 4 * 1024;
/** Maximum concurrent running processes allowed per thread. */
const MAX_RUNNING_PER_THREAD = 16;
/** Maximum ended process records retained per thread for post-exit reads. */
const MAX_ENDED_PER_THREAD = 32;
/** Default watch wake debounce window in milliseconds. */
const DEFAULT_DEBOUNCE_MS = 1_000;
const MIN_DEBOUNCE_MS = 100;
const MAX_DEBOUNCE_MS = 60_000;
/** Default and upper bound for watcher wakes per process to avoid infinite loops. */
const DEFAULT_MAX_WAKES = 20;
const MAX_ALLOWED_WAKES = 100;
/** Wait time before escalating SIGTERM to SIGKILL on process shutdown. */
const FORCE_KILL_DELAY_MS = 2_000;
/** Maximum label length derived from a command string. */
const MAX_LABEL_CHARS = 80;

export const BackgroundProcessMode = Schema.Literals(["task", "watch", "daemon"]);
export type BackgroundProcessMode = typeof BackgroundProcessMode.Type;

export const BackgroundProcessStatus = Schema.Literals(["running", "exited", "stopped", "failed"]);
export type BackgroundProcessStatus = typeof BackgroundProcessStatus.Type;

export interface BackgroundProcessSummary {
  readonly processId: string;
  readonly threadId: ThreadId;
  readonly label: string;
  readonly command: string;
  readonly cwd: string;
  readonly mode: BackgroundProcessMode;
  readonly status: BackgroundProcessStatus;
  readonly pid: number | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly wakeOnExit: boolean;
  readonly watchPattern: string | null;
  readonly wakeCount: number;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

export interface BackgroundProcessReadResult extends BackgroundProcessSummary {
  readonly output: string;
  readonly totalOutputChars: number;
  readonly truncated: boolean;
}

export interface BackgroundProcessStartInput {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly command: string;
  readonly cwd: string;
  readonly label?: string | undefined;
  readonly mode?: BackgroundProcessMode | undefined;
  readonly watchPattern?: string | undefined;
  readonly wakeOnExit?: boolean | undefined;
  readonly debounceMs?: number | undefined;
  readonly maxWakes?: number | undefined;
}

export class BackgroundProcessError extends Schema.TaggedError<BackgroundProcessError>()(
  "BackgroundProcessError",
  {
    code: Schema.Literals([
      "invalid_request",
      "not_found",
      "limit_exceeded",
      "not_running",
      "spawn_failed",
    ]),
    message: Schema.String,
  },
) {}

interface ManagedProcessRecord {
  readonly processId: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly label: string;
  readonly command: string;
  readonly cwd: string;
  readonly mode: BackgroundProcessMode;
  readonly wakeOnExit: boolean;
  readonly watchPattern: string | null;
  readonly watchRegex: RegExp | null;
  readonly debounceMs: number;
  readonly maxWakes: number;
  readonly startedAt: string;
  readonly child: NodeChildProcess.ChildProcessWithoutNullStreams;
  status: BackgroundProcessStatus;
  exitCode: number | null;
  signal: string | null;
  endedAt: string | null;
  output: string;
  totalOutputChars: number;
  truncated: boolean;
  lineRemainder: string;
  pendingMatchedLines: Array<string>;
  debounceFiber: Fiber.Fiber<void, never> | null;
  forceKillFiber: Fiber.Fiber<void, never> | null;
  wakeCount: number;
  stopping: boolean;
}

/**
 * Thread-scoped background process and watcher manager owned by the T3 server.
 *
 * Processes started here live outside any provider CLI process so they keep
 * running across model switches, setting changes, and provider switches, and
 * deliver wakes back to whichever model or provider the thread uses now.
 */
export class BackgroundProcessService extends Context.Service<
  BackgroundProcessService,
  {
    readonly start: (
      input: BackgroundProcessStartInput,
    ) => Effect.Effect<BackgroundProcessSummary, BackgroundProcessError>;
    readonly list: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<BackgroundProcessSummary>>;
    readonly read: (input: {
      readonly threadId: ThreadId;
      readonly processId: string;
      readonly maxChars?: number | undefined;
    }) => Effect.Effect<BackgroundProcessReadResult, BackgroundProcessError>;
    readonly write: (input: {
      readonly threadId: ThreadId;
      readonly processId: string;
      readonly text: string;
      readonly appendNewline?: boolean | undefined;
    }) => Effect.Effect<
      { readonly processId: string; readonly bytesWritten: number },
      BackgroundProcessError
    >;
    readonly stop: (input: {
      readonly threadId: ThreadId;
      readonly processId: string;
    }) => Effect.Effect<BackgroundProcessSummary, BackgroundProcessError>;
    readonly stopForThread: (threadId: ThreadId) => Effect.Effect<number>;
  }
>()("t3/process/BackgroundProcessService") {}

function defaultLabelForCommand(command: string): string {
  const singleLine = command.trim().replace(/\s+/g, " ");
  if (singleLine.length <= MAX_LABEL_CHARS) {
    return singleLine;
  }
  return `${singleLine.slice(0, MAX_LABEL_CHARS - 3)}...`;
}

function clampInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function toSummary(record: ManagedProcessRecord): BackgroundProcessSummary {
  return {
    processId: record.processId,
    threadId: record.threadId,
    label: record.label,
    command: record.command,
    cwd: record.cwd,
    mode: record.mode,
    status: record.status,
    pid: record.child.pid ?? null,
    exitCode: record.exitCode,
    signal: record.signal,
    wakeOnExit: record.wakeOnExit,
    watchPattern: record.watchPattern,
    wakeCount: record.wakeCount,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
  };
}

function appendOutput(record: ManagedProcessRecord, chunk: string): void {
  if (chunk.length === 0) {
    return;
  }
  record.totalOutputChars += chunk.length;
  const combined = record.output + chunk;
  if (combined.length > MAX_OUTPUT_BUFFER_CHARS) {
    record.output = combined.slice(combined.length - MAX_OUTPUT_BUFFER_CHARS);
    record.truncated = true;
  } else {
    record.output = combined;
  }
}

function tailSnippet(text: string, maxChars: number): string {
  const trimmed = text.trimEnd();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `...(truncated)\n${trimmed.slice(trimmed.length - maxChars)}`;
}

function shellSpawnArgs(
  command: string,
  platform: NodeJS.Platform,
): {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
} {
  if (platform === "win32") {
    return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", command] };
  }
  return { file: "/bin/sh", args: ["-c", command] };
}

function sendSignalToChildTree(
  child: NodeChildProcess.ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform,
): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  try {
    if (platform !== "win32") {
      process.kill(-pid, signal);
      return;
    }
  } catch {
    // Fall through to direct child kill if the process group already exited.
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited.
  }
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  const byThread = new Map<ThreadId, Map<string, ManagedProcessRecord>>();

  const threadMap = (threadId: ThreadId): Map<string, ManagedProcessRecord> => {
    let existing = byThread.get(threadId);
    if (existing === undefined) {
      existing = new Map();
      byThread.set(threadId, existing);
    }
    return existing;
  };

  const interruptTimerFiber = (fiber: Fiber.Fiber<void, never> | null): void => {
    if (fiber !== null) {
      runFork(Fiber.interrupt(fiber));
    }
  };

  const terminateChildTree = (record: ManagedProcessRecord): void => {
    interruptTimerFiber(record.debounceFiber);
    record.debounceFiber = null;
    if (record.status !== "running") {
      return;
    }
    sendSignalToChildTree(record.child, "SIGTERM", platform);
    if (record.forceKillFiber === null) {
      record.forceKillFiber = runFork(
        Effect.sleep(Duration.millis(FORCE_KILL_DELAY_MS)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              record.forceKillFiber = null;
              if (record.status === "running") {
                sendSignalToChildTree(record.child, "SIGKILL", platform);
              }
            }),
          ),
        ),
      );
    }
  };

  const pruneEnded = (records: Map<string, ManagedProcessRecord>): void => {
    const ended: Array<ManagedProcessRecord> = [];
    for (const record of records.values()) {
      if (record.status !== "running") {
        ended.push(record);
      }
    }
    if (ended.length <= MAX_ENDED_PER_THREAD) {
      return;
    }
    ended.sort((a, b) => (a.endedAt ?? a.startedAt).localeCompare(b.endedAt ?? b.startedAt));
    const removeCount = ended.length - MAX_ENDED_PER_THREAD;
    for (let index = 0; index < removeCount; index += 1) {
      const target = ended[index];
      if (target !== undefined) {
        records.delete(target.processId);
      }
    }
  };

  const deliverWake = (record: ManagedProcessRecord, text: string): void => {
    runFork(
      Effect.gen(function* () {
        const shell = yield* threads
          .getThreadShell(record.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell === null || shell.deletedAt !== null) {
          record.stopping = true;
          terminateChildTree(record);
          return;
        }
        const uuid = yield* random.uuidV4().pipe(Effect.orDie);
        yield* threads.sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(`server:bg-process-wake:${record.processId}:${uuid}`),
          threadId: record.threadId,
          messageId: MessageId.make(`msg:bg-process-wake:${record.processId}:${uuid}`),
          text,
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
        });
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Background process wake delivery failed", {
            threadId: record.threadId,
            processId: record.processId,
            cause,
          }),
        ),
      ),
    );
  };

  const flushWatchMatches = (record: ManagedProcessRecord): void => {
    record.debounceFiber = null;
    if (record.stopping || record.pendingMatchedLines.length === 0) {
      record.pendingMatchedLines = [];
      return;
    }
    if (record.wakeCount >= record.maxWakes) {
      record.pendingMatchedLines = [];
      return;
    }
    const matchedLines = record.pendingMatchedLines;
    record.pendingMatchedLines = [];
    record.wakeCount += 1;
    const hitLimit = record.wakeCount >= record.maxWakes;
    const body = tailSnippet(matchedLines.join("\n"), MAX_WAKE_SNIPPET_CHARS);
    const limitNote = hitLimit
      ? `\n\nAuto-wake limit (${record.maxWakes}) reached for this watcher. Use t3_process_read to inspect more output or t3_process_stop to stop it.`
      : "";
    const message =
      [
        `[Background watcher event] id=${record.processId} label="${record.label}" matches=${matchedLines.length}`,
        body.length > 0 ? `Matched output:\n\`\`\`\n${body}\n\`\`\`` : "(matched empty output)",
      ].join("\n") + limitNote;
    deliverWake(record, message);
  };

  const handleOutputChunk = (record: ManagedProcessRecord, chunk: string): void => {
    appendOutput(record, chunk);
    const shouldWatch = record.mode === "watch" || record.watchRegex !== null;
    if (!shouldWatch || record.stopping || record.wakeCount >= record.maxWakes) {
      return;
    }
    const combined = record.lineRemainder + chunk;
    const lines = combined.split(/\r?\n/);
    record.lineRemainder = lines.pop() ?? "";
    let matchedAny = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }
      if (record.watchRegex === null || record.watchRegex.test(line)) {
        record.pendingMatchedLines.push(line);
        matchedAny = true;
      }
    }
    if (matchedAny && record.debounceFiber === null) {
      record.debounceFiber = runFork(
        Effect.sleep(Duration.millis(record.debounceMs)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              flushWatchMatches(record);
            }),
          ),
        ),
      );
    }
  };

  const finalizeProcess = (
    record: ManagedProcessRecord,
    status: Exclude<BackgroundProcessStatus, "running">,
    exitCode: number | null,
    signal: string | null,
    spawnErrorMessage?: string,
  ): void => {
    if (record.status !== "running") {
      return;
    }
    interruptTimerFiber(record.debounceFiber);
    record.debounceFiber = null;
    interruptTimerFiber(record.forceKillFiber);
    record.forceKillFiber = null;
    record.status = record.stopping ? "stopped" : status;
    record.exitCode = exitCode;
    record.signal = signal;
    record.endedAt = DateTime.formatIso(DateTime.nowUnsafe());
    if (spawnErrorMessage !== undefined) {
      appendOutput(record, `\n[spawn error] ${spawnErrorMessage}\n`);
    }
    const records = byThread.get(record.threadId);
    if (records !== undefined) {
      pruneEnded(records);
    }

    if (record.stopping || !record.wakeOnExit) {
      record.pendingMatchedLines = [];
      return;
    }
    record.wakeCount += 1;
    const snippet = tailSnippet(record.output, MAX_WAKE_SNIPPET_CHARS);
    const statusParts = [
      `status=${record.status}`,
      ...(exitCode === null ? [] : [`code=${exitCode}`]),
      ...(signal === null ? [] : [`signal=${signal}`]),
    ];
    const message = [
      `[Background process ended] id=${record.processId} label="${record.label}" ${statusParts.join(" ")}`,
      snippet.length > 0 ? `Recent output:\n\`\`\`\n${snippet}\n\`\`\`` : "(no output)",
    ].join("\n");
    deliverWake(record, message);
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const records of byThread.values()) {
        for (const record of records.values()) {
          record.stopping = true;
          interruptTimerFiber(record.debounceFiber);
          record.debounceFiber = null;
          interruptTimerFiber(record.forceKillFiber);
          record.forceKillFiber = null;
          if (record.status === "running") {
            sendSignalToChildTree(record.child, "SIGTERM", platform);
          }
        }
      }
      byThread.clear();
    }),
  );

  const requireRecord = (
    threadId: ThreadId,
    processId: string,
  ): Effect.Effect<ManagedProcessRecord, BackgroundProcessError> => {
    const record = byThread.get(threadId)?.get(processId);
    if (record === undefined) {
      return Effect.fail(
        new BackgroundProcessError({
          code: "not_found",
          message: `Background process "${processId}" was not found on this thread.`,
        }),
      );
    }
    return Effect.succeed(record);
  };

  return BackgroundProcessService.of({
    start: Effect.fn("BackgroundProcessService.start")(function* (input) {
      const command = input.command.trim();
      if (command.length === 0) {
        return yield* new BackgroundProcessError({
          code: "invalid_request",
          message: "Command cannot be empty.",
        });
      }
      const mode: BackgroundProcessMode = input.mode ?? "task";
      const watchPattern = input.watchPattern?.trim() || null;
      const watchRegex =
        watchPattern === null
          ? null
          : yield* Effect.try({
              try: () => new RegExp(watchPattern),
              catch: (error) =>
                new BackgroundProcessError({
                  code: "invalid_request",
                  message: `Invalid watchPattern regular expression: ${error instanceof Error ? error.message : String(error)}`,
                }),
            });

      const records = threadMap(input.threadId);
      let runningCount = 0;
      for (const existing of records.values()) {
        if (existing.status === "running") {
          runningCount += 1;
        }
      }
      if (runningCount >= MAX_RUNNING_PER_THREAD) {
        return yield* new BackgroundProcessError({
          code: "limit_exceeded",
          message: `This thread already has ${MAX_RUNNING_PER_THREAD} running background processes. Stop one before starting another.`,
        });
      }

      const uuid = yield* random.uuidV4().pipe(Effect.orDie);
      const processId = `proc_${uuid.slice(0, 12)}`;
      const wakeOnExit = input.wakeOnExit ?? mode !== "daemon";
      const debounceMs = clampInteger(
        input.debounceMs,
        DEFAULT_DEBOUNCE_MS,
        MIN_DEBOUNCE_MS,
        MAX_DEBOUNCE_MS,
      );
      const maxWakes = clampInteger(input.maxWakes, DEFAULT_MAX_WAKES, 1, MAX_ALLOWED_WAKES);
      const label = input.label?.trim() || defaultLabelForCommand(command);
      const { file, args } = shellSpawnArgs(command, platform);

      const child = yield* Effect.try({
        try: () =>
          NodeChildProcess.spawn(file, [...args], {
            cwd: input.cwd,
            env: process.env,
            detached: platform !== "win32",
            stdio: ["pipe", "pipe", "pipe"],
          }),
        catch: (error) =>
          new BackgroundProcessError({
            code: "spawn_failed",
            message: `Failed to start command: ${error instanceof Error ? error.message : String(error)}`,
          }),
      });

      const startedAt = DateTime.formatIso(yield* DateTime.now);
      const record: ManagedProcessRecord = {
        processId,
        threadId: input.threadId,
        projectId: input.projectId,
        label,
        command,
        cwd: input.cwd,
        mode,
        wakeOnExit,
        watchPattern,
        watchRegex,
        debounceMs,
        maxWakes,
        startedAt,
        child,
        status: "running",
        exitCode: null,
        signal: null,
        endedAt: null,
        output: "",
        totalOutputChars: 0,
        truncated: false,
        lineRemainder: "",
        pendingMatchedLines: [],
        debounceFiber: null,
        forceKillFiber: null,
        wakeCount: 0,
        stopping: false,
      };

      records.set(processId, record);

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => handleOutputChunk(record, chunk));
      child.stderr.on("data", (chunk: string) => handleOutputChunk(record, chunk));
      child.on("error", (error) => {
        finalizeProcess(record, "failed", null, null, error.message);
      });
      child.on("close", (code, signal) => {
        if (record.lineRemainder.length > 0) {
          handleOutputChunk(record, "\n");
        }
        if (record.pendingMatchedLines.length > 0 && !record.wakeOnExit) {
          flushWatchMatches(record);
        }
        finalizeProcess(record, "exited", code, signal);
      });

      return toSummary(record);
    }),

    list: Effect.fn("BackgroundProcessService.list")((threadId) =>
      Effect.sync(() => {
        const records = byThread.get(threadId);
        return records === undefined ? [] : [...records.values()].map(toSummary);
      }),
    ),

    read: Effect.fn("BackgroundProcessService.read")(function* (input) {
      const record = yield* requireRecord(input.threadId, input.processId);
      const maxChars = clampInteger(input.maxChars, DEFAULT_READ_CHARS, 1, MAX_READ_CHARS);
      const output =
        record.output.length <= maxChars
          ? record.output
          : record.output.slice(record.output.length - maxChars);
      return {
        ...toSummary(record),
        output,
        totalOutputChars: record.totalOutputChars,
        truncated: record.truncated || record.output.length > maxChars,
      };
    }),

    write: Effect.fn("BackgroundProcessService.write")(function* (input) {
      const record = yield* requireRecord(input.threadId, input.processId);
      if (record.status !== "running" || record.child.stdin.destroyed) {
        return yield* new BackgroundProcessError({
          code: "not_running",
          message: `Background process "${input.processId}" is not running (status: ${record.status}).`,
        });
      }
      const payload = input.appendNewline === false ? input.text : `${input.text}\n`;
      yield* Effect.try({
        try: () => {
          record.child.stdin.write(payload);
        },
        catch: (error) =>
          new BackgroundProcessError({
            code: "not_running",
            message: `Could not write to process "${input.processId}": ${error instanceof Error ? error.message : String(error)}`,
          }),
      });
      return {
        processId: record.processId,
        bytesWritten: Buffer.byteLength(payload, "utf8"),
      };
    }),

    stop: Effect.fn("BackgroundProcessService.stop")(function* (input) {
      const record = yield* requireRecord(input.threadId, input.processId);
      if (record.status === "running") {
        record.stopping = true;
        terminateChildTree(record);
        record.status = "stopped";
        record.endedAt = DateTime.formatIso(yield* DateTime.now);
      }
      return toSummary(record);
    }),

    stopForThread: Effect.fn("BackgroundProcessService.stopForThread")(function* (threadId) {
      const records = byThread.get(threadId);
      if (records === undefined) {
        return 0;
      }
      const endedAt = DateTime.formatIso(yield* DateTime.now);
      let stopped = 0;
      for (const record of records.values()) {
        if (record.status === "running") {
          record.stopping = true;
          terminateChildTree(record);
          record.status = "stopped";
          record.endedAt = endedAt;
          stopped += 1;
        }
      }
      return stopped;
    }),
  });
});

/** Scoped layer that cleans up all managed background processes when the server stops. */
export const layer = Layer.effect(BackgroundProcessService, make);
