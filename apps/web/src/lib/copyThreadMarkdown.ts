import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type ThreadMarkdownMode, threadMarkdown } from "@t3tools/client-runtime/thread-markdown";
import type {
  EnvironmentId,
  OrchestrationV2ThreadTranscript,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { getMessages, msg, part, plural } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import { orchestrationEnvironment } from "../state/orchestration";
import { readPreparedConnection } from "../state/session";

/**
 * Copies the whole thread as Markdown, including history the transcript has not paged in.
 * The server reads the full thread, so this works for archived threads too.
 */
export async function copyThreadMarkdown(
  threadRef: ScopedThreadRef,
  mode: ThreadMarkdownMode,
): Promise<void> {
  const m = await getMessages();
  try {
    const transcript = await runAtomCommand(
      appAtomRegistry,
      orchestrationEnvironment.threadTranscript,
      { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
      { reportFailure: false },
    );
    if (transcript._tag !== "Success") throw squashAtomCommandFailure(transcript);
    const { markdown, messageCount } = threadMarkdown(
      transcript.value,
      mode,
      await mintImageUrls(threadRef.environmentId, transcript.value),
    );
    await writeTextToClipboard(markdown, {
      target: "thread markdown",
      unavailableMessage: msg("Clipboard API is unavailable while copying the chat."),
      failureMessage: msg("Failed to copy the chat to the clipboard."),
    });
    toastManager.add({
      type: "success",
      title: m(
        msg`${plural(
          { count: messageCount },
          {
            one: part`Copied ${{ count: messageCount }} message`,
            other: part`Copied ${{ count: messageCount }} messages`,
          },
        )}`,
      ),
    });
  } catch (error) {
    console.error("[copyThreadMarkdown] copy failed", { threadRef, mode, error });
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not copy chat")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  }
}

/** Signed asset links expire after an hour. An image that fails to mint is named instead. */
async function mintImageUrls(
  environmentId: EnvironmentId,
  transcript: OrchestrationV2ThreadTranscript,
): Promise<ReadonlyMap<string, string>> {
  const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
  if (!httpBaseUrl) return new Map();
  const imageIds = new Set(
    transcript.items.flatMap(({ item }) =>
      item.type === "user_message" || item.type === "assistant_message"
        ? (item.attachments ?? []).flatMap((attachment) =>
            attachment.type === "image" ? [attachment.id] : [],
          )
        : [],
    ),
  );
  const minted = await Promise.all(
    Array.from(imageIds, async (attachmentId) => {
      const result = await executeAtomQuery(
        appAtomRegistry,
        assetEnvironment.createUrl({
          environmentId,
          input: { resource: { _tag: "attachment", attachmentId } },
        }),
        { label: "copy chat image", reportFailure: false },
      );
      const url =
        result._tag === "Success" ? resolveAssetUrl(httpBaseUrl, result.value.relativeUrl) : null;
      return url === null ? [] : [[attachmentId, url] as const];
    }),
  );
  return new Map(minted.flat());
}
