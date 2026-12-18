import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

/** The current minute. With `live` false it is read on render only, so the minute never re-renders. */
export function useNowMinute(live = true): string {
  return useSyncExternalStore(
    live ? minuteTick.subscribe : noSubscription,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
}
