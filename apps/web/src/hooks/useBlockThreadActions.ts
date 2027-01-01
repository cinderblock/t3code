import { scopeBlockerRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadBlockUntil } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, mSource, useMessages } from "gt-react";

import { readEnvironmentSupportsBlocking, readThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { showThreadUndoNotice } from "./showThreadUndoNotice";

class ThreadBlockingUnsupportedError extends Schema.TaggedError<ThreadBlockingUnsupportedError>()(
  "ThreadBlockingUnsupportedError",
  {
    environmentId: EnvironmentId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return mSource(
      msg(
        "This environment's server does not support blocked threads yet. Update the server to use them.",
      ),
    );
  }
}

/** Lightweight block/unblock commands with undo notice; safe to use in small components. */
export function useBlockThreadActions() {
  const m = useMessages();
  const blockThreadMutation = useOrchestrationCommand(threadEnvironment.block, {
    reportFailure: false,
  });
  const unblockThreadMutation = useOrchestrationCommand(threadEnvironment.unblock, {
    reportFailure: false,
  });

  const unblockThread = async (target: ScopedThreadRef) => {
    ThreadUndo.invalidate("block", scopedThreadKey(target));
    return unblockThreadMutation({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    });
  };

  /**
   * `blocker` may be in an environment `target`'s server links to. Without `continueWhenDone`, a
   * wait on the same thread keeps its choice and a new one is on.
   */
  const blockThread = async (
    target: ScopedThreadRef,
    blocker: ScopedThreadRef,
    until: ThreadBlockUntil,
    continueWhenDone?: boolean,
  ) => {
    const blockerInput = (ref: ScopedThreadRef) => ({
      blockerThreadId: ref.threadId,
      ...(ref.environmentId === target.environmentId
        ? {}
        : { blockerEnvironmentId: ref.environmentId }),
    });
    if (!readEnvironmentSupportsBlocking(target.environmentId)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadBlockingUnsupportedError({
            environmentId: target.environmentId,
            threadId: target.threadId,
          }),
        ),
      );
    }
    const key = scopedThreadKey(target);
    const previous = readThreadShell(target)?.blockedOn ?? null;
    const continues =
      continueWhenDone ??
      (previous === null ||
        scopedThreadKey(scopeBlockerRef(target.environmentId, previous)) !==
          scopedThreadKey(blocker) ||
        previous.continueWhenDone !== false);
    ThreadUndo.invalidate("snooze", key);
    const action = ThreadUndo.begin("block", key);
    const result = await blockThreadMutation({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        ...blockerInput(blocker),
        until,
        continueWhenDone: continues,
      },
    });
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    showThreadUndoNotice({
      action: "Blocked",
      claim: action,
      undo: () =>
        previous !== null
          ? blockThreadMutation({
              environmentId: target.environmentId,
              input: {
                threadId: target.threadId,
                ...blockerInput(scopeBlockerRef(target.environmentId, previous)),
                until: previous.until,
                continueWhenDone: previous.continueWhenDone !== false,
              },
            })
          : unblockThread(target),
      failureTitle: m(msg("Failed to undo block")),
    });
    return result;
  };

  return { blockThread, unblockThread };
}
