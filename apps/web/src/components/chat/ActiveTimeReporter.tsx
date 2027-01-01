import { useAtomValue } from "@effect/atom-react";
import { createActiveTimeTracker } from "@t3tools/client-runtime/state/active-time";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useSyncExternalStore } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";

const tracker = createActiveTimeTracker({
  now: () => Date.now(),
  newId: randomUUID,
  isEnabled: (environmentId) =>
    appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.recordActiveTime ===
    true,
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

const noSettingsAtom = Atom.make<ServerSettings | null>(null);
const notRunningAtom = Atom.make(false);

// Only whether a run is open: reading the shell itself would re-render on every streamed update.
const threadRunningAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const run = get(environmentThreadShells.threadShellAtom(parseThreadKey(key)))?.latestRun;
    return run != null && run.completedAt === null;
  }).pipe(Atom.withLabel(`active-time-running:${key}`)),
);

const isDocumentViewed = () => {
  const activity = getDocumentActivity();
  return activity.visible && activity.focused;
};

const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

/**
 * Tells the tracker which thread this window shows while it is focused and visible, for
 * environments that turned on "Record active time". Mounted once, by the chat layout.
 */
export function ActiveTimeReporter(props: { readonly threadRef: ScopedThreadRef | null }) {
  const { threadRef } = props;
  const recording =
    useAtomValue(
      threadRef ? serverEnvironment.settingsValueAtom(threadRef.environmentId) : noSettingsAtom,
    )?.recordActiveTime === true;
  const running = useAtomValue(
    threadRef ? threadRunningAtom(threadKey(threadRef)) : notRunningAtom,
  );
  const viewed = useSyncExternalStore(subscribeDocumentActivity, isDocumentViewed);
  const viewingKey = recording && viewed && threadRef ? threadKey(threadRef) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tracker is outside React; it learns what is shown here.
  useEffect(() => {
    tracker.setViewing(viewingKey === null ? null : parseThreadKey(viewingKey));
  }, [viewingKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tracker is outside React; a running thread waits longer for input.
  useEffect(() => {
    tracker.setStreaming(running);
  }, [running]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window input and page hide are browser events.
  useEffect(() => {
    const noteInput = () => tracker.noteInput();
    const checkpoint = () => tracker.checkpoint();
    for (const event of INPUT_EVENTS) {
      window.addEventListener(event, noteInput, { passive: true, capture: true });
    }
    window.addEventListener("pagehide", checkpoint);
    return () => {
      for (const event of INPUT_EVENTS) {
        window.removeEventListener(event, noteInput, { capture: true });
      }
      window.removeEventListener("pagehide", checkpoint);
      tracker.setViewing(null);
    };
  }, []);

  return null;
}
