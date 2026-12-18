import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells } from "../state/threads";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";
import { pickNextThreadNeedingYou } from "./nextThreadNeedingYou.logic";

/** Opens the next thread that waits on the user, or says that none does. */
export function goToNextThreadNeedingYou(router: AnyRouter): void {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const next = pickNextThreadNeedingYou(
    appAtomRegistry.get(environmentThreadShells.navigationThreadShellsAtom),
    target?.kind === "server" ? scopedThreadKey(target.threadRef) : null,
  );
  if (next === null) {
    void getMessages().then((m) =>
      toastManager.add({
        id: "next-thread-needs-you",
        type: "info",
        title: m(msg("No thread needs you")),
        timeout: 1500,
      }),
    );
    return;
  }
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(scopeThreadRef(next.environmentId, next.id)),
  });
}
