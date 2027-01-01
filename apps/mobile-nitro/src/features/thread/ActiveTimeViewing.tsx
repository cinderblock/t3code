import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useSyncExternalStore } from "react";

import { useIsFocused } from "../../lib/screenState.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import {
  activeTimeRecordingAtom,
  activeTimeThreadRunningAtom,
  claimActiveTimeViewing,
  setActiveTimeStreaming,
} from "../../state/activeTime.ts";

const isAppActive = () => currentAppState() === "active";

/**
 * Tells the active-time tracker this thread is on screen while its screen is focused and the app
 * is active, for environments that turned on "Record active time". A child of the thread screen,
 * so focus and app state changes do not re-render the thread.
 */
export function ActiveTimeViewing(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const focused = useIsFocused();
  const active = useSyncExternalStore(onAppStateChange, isAppActive);
  const recording = useAtomValue(activeTimeRecordingAtom(threadRef.environmentId));
  const running = useAtomValue(activeTimeThreadRunningAtom(threadKey(threadRef)));
  const viewingKey = focused && active && recording ? threadKey(threadRef) : null;

  useEffect(() => {
    if (viewingKey !== null) setActiveTimeStreaming(running);
  }, [viewingKey, running]);

  useEffect(() => {
    if (viewingKey === null) return;
    return claimActiveTimeViewing(parseThreadKey(viewingKey));
  }, [viewingKey]);

  return null;
}
