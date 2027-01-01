import { useAtomValue } from "@effect/atom-react";
import { createActiveTimeTracker } from "@t3tools/client-runtime/state/active-time";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";
import { AppState } from "react-native";

import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";

const recordingAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) => get(serverEnvironment.settingsValueAtom(environmentId))?.recordActiveTime === true,
  ).pipe(Atom.withLabel(`mobile-active-time-recording:${environmentId}`)),
);

const tracker = createActiveTimeTracker({
  now: () => Date.now(),
  newId: uuidv4,
  isEnabled: (environmentId) => appAtomRegistry.get(recordingAtom(environmentId)),
  send: async (environmentId, intervals) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.recordActivity,
      { environmentId, input: { intervals } },
      { reportFailure: false },
    );
    return result._tag === "Success";
  },
});

// Only whether a run is open: reading the shell itself would re-render on every streamed update.
const threadRunningAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const run = get(environmentThreadShells.threadShellAtom(parseThreadKey(key)))?.latestRun;
    return run != null && run.completedAt === null;
  }).pipe(Atom.withLabel(`mobile-active-time-running:${key}`)),
);

const notAtom = Atom.make(false);

export const noteActiveTimeInput = () => tracker.noteInput();

/** Returning to the app counts as input; leaving it sends the open interval. */
export function installActiveTimeTracking(): () => void {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") tracker.noteInput();
    else if (state === "background") tracker.checkpoint();
  });
  return () => {
    subscription.remove();
    tracker.dispose();
  };
}

// Covered screens stay mounted and a blurring screen may clean up after the next one claims,
// so only the latest claim may clear the viewed thread.
let viewingClaim: object | null = null;

/** Reports `threadRef` as viewed while it is set; the caller passes null unless focused and active. */
export function useActiveTimeViewing(threadRef: ScopedThreadRef | null) {
  const recording = useAtomValue(threadRef ? recordingAtom(threadRef.environmentId) : notAtom);
  const running = useAtomValue(threadRef ? threadRunningAtom(threadKey(threadRef)) : notAtom);
  const viewingKey = recording && threadRef ? threadKey(threadRef) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tracker is outside React; a running thread waits longer for input.
  useEffect(() => {
    if (viewingKey !== null) tracker.setStreaming(running);
  }, [viewingKey, running]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tracker is outside React; it learns which thread is on screen.
  useEffect(() => {
    if (viewingKey === null) return;
    const claim = {};
    viewingClaim = claim;
    tracker.setViewing(parseThreadKey(viewingKey));
    return () => {
      if (viewingClaim !== claim) return;
      viewingClaim = null;
      tracker.setViewing(null);
    };
  }, [viewingKey]);
}
