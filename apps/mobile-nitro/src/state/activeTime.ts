import { createActiveTimeTracker } from "@t3tools/client-runtime/state/active-time";
import { parseThreadKey } from "@t3tools/client-runtime/state/entities";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { onAppStateChange } from "../platform/deviceSignals.ts";
import { randomUUID } from "../platform/native.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { environmentThreadShells } from "./threads.ts";

export const activeTimeRecordingAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) => get(serverEnvironment.settingsValueAtom(environmentId))?.recordActiveTime === true,
  ).pipe(Atom.withLabel(`nitro-active-time-recording:${environmentId}`)),
);

// Only whether a run is open: reading the shell itself would re-render on every streamed update.
export const activeTimeThreadRunningAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const run = get(environmentThreadShells.threadShellAtom(parseThreadKey(key)))?.latestRun;
    return run != null && run.completedAt === null;
  }).pipe(Atom.withLabel(`nitro-active-time-running:${key}`)),
);

const tracker = createActiveTimeTracker({
  now: () => Date.now(),
  newId: randomUUID,
  isEnabled: (environmentId) => appAtomRegistry.get(activeTimeRecordingAtom(environmentId)),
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

export const noteActiveTimeInput = () => tracker.noteInput();

/** Returning to the app counts as input; leaving it sends the open interval. */
export function installActiveTimeTracking(): () => void {
  const stop = onAppStateChange((state) => {
    if (state === "active") tracker.noteInput();
    else if (state === "background") tracker.checkpoint();
  });
  return () => {
    stop();
    tracker.dispose();
  };
}

// Covered screens stay mounted and a blurring screen may clean up after the next one claims,
// so only the latest claim may clear the viewed thread.
let viewingClaim: object | null = null;

/** Reports `ref` as the viewed thread until the returned release runs or another claim replaces it. */
export function claimActiveTimeViewing(ref: ScopedThreadRef): () => void {
  const claim = {};
  viewingClaim = claim;
  tracker.setViewing(ref);
  return () => {
    if (viewingClaim !== claim) return;
    viewingClaim = null;
    tracker.setViewing(null);
  };
}

export const setActiveTimeStreaming = (streaming: boolean) => tracker.setStreaming(streaming);
