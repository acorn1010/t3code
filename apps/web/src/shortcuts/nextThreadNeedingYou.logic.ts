import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { sortThreads, type ThreadSortInput } from "@t3tools/client-runtime/state/thread-sort";
import {
  resolveThreadRequest,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";

import type { SidebarThreadSummary } from "../types";

type NeedsYouThreadInput = ThreadListStatusInput &
  ThreadSortInput &
  Pick<SidebarThreadSummary, "environmentId" | "id">;

/**
 * The next thread after the open one that waits on the user (an approval, a
 * question or a guest request), most recent first, wrapping at the end.
 * Returns the open thread when it is the only one, and null when none waits.
 */
export function pickNextThreadNeedingYou<T extends NeedsYouThreadInput>(
  threads: ReadonlyArray<T>,
  currentThreadKey: string | null,
): T | null {
  const ordered = sortThreads(threads, "updated_at");
  const start = ordered.findIndex(
    (thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === currentThreadKey,
  );
  for (let step = 1; step <= ordered.length; step += 1) {
    const thread = ordered[(start + step) % ordered.length]!;
    if (resolveThreadRequest(thread) !== null) return thread;
  }
  return null;
}
