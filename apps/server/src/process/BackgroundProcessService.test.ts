import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BackgroundProcessService from "./BackgroundProcessService.ts";

const makeTestHarness = Effect.fn("BackgroundProcessService.test.makeTestHarness")(
  function* (options?: { readonly deletedThreadIds?: ReadonlySet<ThreadId> }) {
    const sentMessages: Array<ThreadManagementService.ThreadManagementSendInput> = [];
    const wakeQueue = yield* Queue.unbounded<ThreadManagementService.ThreadManagementSendInput>();
    const deletedThreadIds = options?.deletedThreadIds ?? new Set<ThreadId>();
    const projectId = ProjectId.make("project-bg-test");

    const mockThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed(
          deletedThreadIds.has(threadId)
            ? null
            : ({
                id: threadId,
                projectId,
                deletedAt: null,
              } as unknown as NonNullable<
                Effect.Success<
                  ReturnType<
                    ThreadManagementService.ThreadManagementService["Service"]["getThreadShell"]
                  >
                >
              >),
        ),
      sendToThread: (input) =>
        Queue.offer(wakeQueue, input).pipe(
          Effect.tap(() => Effect.sync(() => sentMessages.push(input))),
          Effect.as({} as unknown as ThreadManagementService.ThreadManagementSendResult),
        ),
    });

    const layer = BackgroundProcessService.layer.pipe(
      Layer.provide(Layer.mergeAll(mockThreads, NodeCrypto.layer)),
    );

    return { layer, projectId, sentMessages, wakeQueue };
  },
);

describe("BackgroundProcessService", () => {
  it.live(
    "runs a task process, captures output, and wakes the thread on exit without pinning a model",
    () =>
      Effect.gen(function* () {
        const { layer, projectId, wakeQueue } = yield* makeTestHarness();
        const threadId = ThreadId.make("thread-bg-task");

        yield* Effect.gen(function* () {
          const service = yield* BackgroundProcessService.BackgroundProcessService;
          const started = yield* service.start({
            threadId,
            projectId,
            command: `${JSON.stringify(process.execPath)} -e "console.log('hello-task')"`,
            cwd: process.cwd(),
            label: "unit-task",
            mode: "task",
          });

          expect(started.status).toBe("running");
          expect(started.mode).toBe("task");
          expect(started.wakeOnExit).toBe(true);

          const wake = yield* Queue.take(wakeQueue);
          expect(wake.threadId).toBe(threadId);
          expect(wake.projectId).toBe(projectId);
          expect(wake.mode).toBe("auto");
          expect(wake.modelSelection).toBeUndefined();
          expect(wake.createdBy).toBe("system");
          expect(wake.creationSource).toBe("server");
          expect(wake.text).toContain("unit-task");
          expect(wake.text).toContain("hello-task");

          const read = yield* service.read({ threadId, processId: started.processId });
          expect(read.status).toBe("exited");
          expect(read.exitCode).toBe(0);
          expect(read.output).toContain("hello-task");
        }).pipe(Effect.provide(layer));
      }),
  );

  it.live("watches matching lines, batches wakes, and respects maxWakes", () =>
    Effect.gen(function* () {
      const { layer, projectId, sentMessages, wakeQueue } = yield* makeTestHarness();
      const threadId = ThreadId.make("thread-bg-watch");

      yield* Effect.gen(function* () {
        const service = yield* BackgroundProcessService.BackgroundProcessService;
        const script = [
          "console.log('noise-1');",
          "console.log('ALERT: first');",
          "console.log('ALERT: second');",
          "setTimeout(() => console.log('ALERT: third'), 250);",
          "setTimeout(() => console.log('ALERT: fourth'), 500);",
          "setTimeout(() => process.exit(0), 650);",
        ].join(" ");

        const started = yield* service.start({
          threadId,
          projectId,
          command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`,
          cwd: process.cwd(),
          label: "log-watcher",
          mode: "watch",
          watchPattern: "^ALERT:",
          wakeOnExit: true,
          debounceMs: 120,
          maxWakes: 2,
        });

        const firstWake = yield* Queue.take(wakeQueue);
        const secondWake = yield* Queue.take(wakeQueue);
        const exitWake = yield* Queue.take(wakeQueue);

        expect(sentMessages.length).toBe(3);
        expect(firstWake.text).toContain("ALERT: first");
        expect(firstWake.text).toContain("ALERT: second");
        expect(firstWake.text).not.toContain("noise-1");
        expect(secondWake.text).toContain("Auto-wake limit (2) reached");
        expect(exitWake.text).toContain("[Background process ended]");

        const read = yield* service.read({ threadId, processId: started.processId });
        expect(read.status).toBe("exited");
        expect(read.wakeCount).toBe(3);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.live(
    "supports writing stdin to an interactive subprocess and stopping without an exit wake",
    () =>
      Effect.gen(function* () {
        const { layer, projectId, sentMessages, wakeQueue } = yield* makeTestHarness();
        const threadId = ThreadId.make("thread-bg-interactive");
        const otherThreadId = ThreadId.make("thread-bg-other");

        yield* Effect.gen(function* () {
          const service = yield* BackgroundProcessService.BackgroundProcessService;
          const script = [
            "process.stdin.setEncoding('utf8');",
            "process.stdin.on('data', (chunk) => process.stdout.write('ECHO:' + chunk));",
          ].join(" ");

          const started = yield* service.start({
            threadId,
            projectId,
            command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`,
            cwd: process.cwd(),
            label: "repl",
            mode: "watch",
            watchPattern: "^ECHO:",
            debounceMs: 100,
          });

          const wrote = yield* service.write({
            threadId,
            processId: started.processId,
            text: "ping-after-model-switch",
          });
          expect(wrote.bytesWritten).toBeGreaterThan(0);

          const echoWake = yield* Queue.take(wakeQueue);
          expect(echoWake.text).toContain("ECHO:ping-after-model-switch");

          const snapshot = yield* service.read({ threadId, processId: started.processId });
          expect(snapshot.output).toContain("ECHO:ping-after-model-switch");

          // Another thread cannot read or stop this process.
          const crossThread = yield* service
            .read({ threadId: otherThreadId, processId: started.processId })
            .pipe(Effect.flip);
          expect(crossThread.code).toBe("not_found");

          const stopped = yield* service.stop({ threadId, processId: started.processId });
          expect(stopped.status).toBe("stopped");
          expect(sentMessages).toHaveLength(1);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.live("rejects invalid watchPattern regex and cleans up running processes on scope close", () =>
    Effect.gen(function* () {
      const { layer, projectId } = yield* makeTestHarness();
      const threadId = ThreadId.make("thread-bg-cleanup");

      const scope = yield* Scope.make();
      const service = yield* Layer.buildWithScope(layer, scope).pipe(
        Effect.flatMap((ctx) =>
          Effect.provide(BackgroundProcessService.BackgroundProcessService, ctx),
        ),
      );

      const invalid = yield* service
        .start({
          threadId,
          projectId,
          command: "echo hi",
          cwd: process.cwd(),
          mode: "watch",
          watchPattern: "[unclosed",
        })
        .pipe(Effect.flip);
      expect(invalid.code).toBe("invalid_request");

      const started = yield* service.start({
        threadId,
        projectId,
        command: `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 1000)"`,
        cwd: process.cwd(),
        mode: "daemon",
      });
      expect(started.pid).not.toBeNull();

      yield* Scope.close(scope, Exit.void);
    }),
  );
});
