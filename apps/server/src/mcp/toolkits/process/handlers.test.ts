import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type ProviderInteractionMode, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as BackgroundProcessService from "../../../process/BackgroundProcessService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";

function makeProcessToolkitLayer(interactionMode: ProviderInteractionMode) {
  const threadId = ThreadId.make("thread-process-mcp");
  const baseShell = liveThreadShell(threadId, { interactionMode });
  const threadShell = {
    ...baseShell,
    worktreePath: process.cwd(),
  };
  const projectId = threadShell.projectId;

  const mockThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: () => Effect.succeed(threadShell),
    sendToThread: () =>
      Effect.succeed({} as unknown as ThreadManagementService.ThreadManagementSendResult),
  });

  const mockProjects = Layer.mock(ProjectService.ProjectService)({
    getShell: () =>
      Effect.succeedSome({
        id: projectId,
        workspaceRoot: process.cwd(),
      } as unknown as Effect.Success<
        ReturnType<ProjectService.ProjectService["Service"]["getShell"]>
      > extends Option.Option<infer A>
        ? A
        : never),
  });

  const processLayer = BackgroundProcessService.layer.pipe(
    Layer.provide(Layer.mergeAll(mockThreads, NodeCrypto.layer)),
  );

  const serverLayer = McpHttpServer.layerProcessToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(Layer.mergeAll(mockThreads, mockProjects, processLayer)),
  );

  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-process-mcp"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId,
      providerSessionId: "provider-session-1",
      providerInstanceId: threadShell.providerInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  const client = McpSchema.McpServerClient.of({
    clientId: 1,
    clientCapabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
    protocolVersion: "2025-06-18",
    initializePayload: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mcp-test", version: "1.0.0" },
    },
    getClient: Effect.die("unused"),
  });

  return { serverLayer, scope, client };
}

describe("ProcessToolkit MCP handlers", () => {
  it.live("starts, lists, reads, writes, and stops a background process through MCP", () =>
    Effect.gen(function* () {
      const { serverLayer, scope, client } = makeProcessToolkitLayer("default");

      yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const call = (name: string, args: Record<string, unknown>) =>
          server
            .callTool({ name, arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

        const startResult = yield* call("t3_process_start", {
          command: `${JSON.stringify(process.execPath)} -e "process.stdin.on('data', (d) => process.stdout.write('GOT:' + d))"`,
          label: "mcp-repl",
          mode: "daemon",
        });
        expect(startResult.isError).not.toBe(true);
        const started = startResult.structuredContent as { readonly processId: string };
        expect(started.processId).toMatch(/^proc_/);

        const listResult = yield* call("t3_process_list", {});
        expect(listResult.isError).not.toBe(true);
        const listed = listResult.structuredContent as {
          readonly processes: ReadonlyArray<{ readonly processId: string; readonly label: string }>;
        };
        expect(listed.processes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ processId: started.processId, label: "mcp-repl" }),
          ]),
        );

        const writeResult = yield* call("t3_process_write", {
          processId: started.processId,
          text: "hello-mcp",
        });
        expect(writeResult.isError).not.toBe(true);

        const readResult = yield* call("t3_process_read", {
          processId: started.processId,
        });
        expect(readResult.isError).not.toBe(true);

        const stopResult = yield* call("t3_process_stop", {
          processId: started.processId,
        });
        expect(stopResult.isError).not.toBe(true);
        expect(stopResult.structuredContent).toEqual(
          expect.objectContaining({ processId: started.processId, status: "stopped" }),
        );
      }).pipe(Effect.provide(serverLayer));
    }),
  );

  it.live("blocks process starts in Plan mode while allowing list calls", () =>
    Effect.gen(function* () {
      const { serverLayer, scope, client } = makeProcessToolkitLayer("plan");

      yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const call = (name: string, args: Record<string, unknown>) =>
          server
            .callTool({ name, arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

        const listResult = yield* call("t3_process_list", {});
        expect(listResult.isError).not.toBe(true);

        const startResult = yield* call("t3_process_start", {
          command: "echo should-not-run",
          mode: "task",
        });
        expect(startResult.isError).toBe(true);
        expect(JSON.stringify(startResult)).toContain("Plan mode");
      }).pipe(Effect.provide(serverLayer));
    }),
  );
});
