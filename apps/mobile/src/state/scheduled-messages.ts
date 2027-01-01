import { useAtomValue } from "@effect/atom-react";
import {
  createUsageEnvironmentAtoms,
  waitingThreadShelves,
} from "@t3tools/client-runtime/state/quota";
import type { WaitingShelf } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { mobilePreferencesAtom } from "./preferences";

const usageEnvironment = createUsageEnvironmentAtoms(connectionAtomRuntime);

const NO_WAITING_THREADS: ReadonlyMap<string, WaitingShelf> = new Map();

/**
 * How each thread with an unsent send-later message waits, by `${environmentId}:${threadId}`,
 * across the comma-joined environment ids. Used only for Working placement and the row status.
 */
const waitingThreadShelvesAtom = Atom.family((environmentIds: string) =>
  Atom.make((get): ReadonlyMap<string, WaitingShelf> => {
    const shelves = environmentIds
      .split(",")
      .filter((environmentId) => environmentId.length > 0)
      .flatMap((environmentId) => {
        const projection = Option.getOrNull(
          AsyncResult.value(
            get(
              usageEnvironment.queuedMessagesProjection({
                environmentId: environmentId as EnvironmentId,
                input: {},
              }),
            ),
          ),
        );
        return [...waitingThreadShelves(environmentId, projection?.messages ?? [])];
      });
    return shelves.length === 0 ? NO_WAITING_THREADS : new Map(shelves);
  }).pipe(Atom.withLabel(`mobile-waiting-thread-shelves:${environmentIds}`)),
);

const threadWaitingShelfAtom = Atom.family((key: string) =>
  Atom.make((get): WaitingShelf | null => {
    const [environmentId, threadId] = JSON.parse(key) as [string, string];
    return get(waitingThreadShelvesAtom(environmentId)).get(`${environmentId}:${threadId}`) ?? null;
  }).pipe(Atom.withLabel(`mobile-thread-waiting-shelf:${key}`)),
);

const notWaitingAtom = Atom.make((): WaitingShelf | null => null);

function useScheduledMessagesWorking(): boolean {
  const preferences = useAtomValue(mobilePreferencesAtom);
  return (
    AsyncResult.isSuccess(preferences) &&
    preferences.value.workingShelfEnabled !== false &&
    preferences.value.scheduledMessagesWorking !== false
  );
}

/** How threads in `environmentIds` with a send-later message wait, when the user counts those as working. */
export function useWaitingThreadShelves(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyMap<string, WaitingShelf> {
  const enabled = useScheduledMessagesWorking();
  return useAtomValue(
    waitingThreadShelvesAtom(enabled ? [...new Set(environmentIds)].sort().join(",") : ""),
  );
}

/** Whether one row should read "Scheduled" or "Held"; re-renders only when that answer changes. */
export function useThreadWaitingShelf(thread: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
}): WaitingShelf | null {
  const enabled = useScheduledMessagesWorking();
  return useAtomValue(
    enabled
      ? threadWaitingShelfAtom(JSON.stringify([thread.environmentId, thread.id]))
      : notWaitingAtom,
  );
}
