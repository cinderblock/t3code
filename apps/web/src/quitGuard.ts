import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopActiveWorkThread } from "@t3tools/contracts/ipc";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { environmentCatalog } from "./connection/catalog";
import { isDesktopLocalConnectionTarget } from "./connection/desktopLocal";
import { orchestrationEnvironment } from "./state/orchestration";

const NO_THREADS: ReadonlyArray<DesktopActiveWorkThread> = [];

export interface QuitGuardState {
  /** The desktop app is waiting on the user before it quits. */
  readonly confirming: boolean;
  readonly threads: ReadonlyArray<DesktopActiveWorkThread>;
}

let state: QuitGuardState = { confirming: false, threads: NO_THREADS };
const listeners = new Set<() => void>();

const setState = (next: Partial<QuitGuardState>) => {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
};

export function subscribeQuitGuard(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const readQuitGuard = () => state;

/**
 * Reports the threads working on backends this desktop app hosts, so quitting can ask first.
 * Remote environments keep running when the app quits, so they are left out.
 */
export function startQuitGuard(registry: AtomRegistry.AtomRegistry): () => void {
  const bridge = window.desktopBridge;
  if (bridge === undefined) return () => {};

  const byEnvironment = new Map<EnvironmentId, ReadonlyArray<DesktopActiveWorkThread>>();
  const watched = new Map<EnvironmentId, () => void>();
  let reportedKey = "";

  const publish = () => {
    const next = [...byEnvironment.values()].flat();
    const key = JSON.stringify(next);
    if (key === reportedKey) return;
    reportedKey = key;
    const threads = next.length === 0 ? NO_THREADS : next;
    setState({ threads });
    void bridge.setActiveWork(threads).catch(() => undefined);
  };

  const watch = (environmentId: EnvironmentId) =>
    registry.subscribe(
      orchestrationEnvironment.activeWork({ environmentId, input: {} }),
      (result) => {
        const threads = Option.match(AsyncResult.value(result), {
          onNone: () => NO_THREADS,
          onSome: (work) =>
            work.threads.map((thread) => ({
              environmentId,
              threadId: thread.threadId,
              title: thread.title,
              kind: thread.kind,
            })),
        });
        byEnvironment.set(environmentId, threads);
        publish();
      },
      { immediate: true },
    );

  const reconcile = () => {
    const catalog = registry.get(environmentCatalog.catalogValueAtom);
    const hosted = new Set<EnvironmentId>();
    for (const environmentId of enabledEnvironmentIds(catalog)) {
      const target = catalog.entries.get(environmentId)?.target;
      if (
        target !== undefined &&
        (target._tag === "PrimaryConnectionTarget" || isDesktopLocalConnectionTarget(target))
      ) {
        hosted.add(environmentId);
      }
    }
    for (const [environmentId, unsubscribe] of watched) {
      if (hosted.has(environmentId)) continue;
      unsubscribe();
      watched.delete(environmentId);
      byEnvironment.delete(environmentId);
    }
    for (const environmentId of hosted) {
      if (!watched.has(environmentId)) watched.set(environmentId, watch(environmentId));
    }
    publish();
  };

  const unsubscribeConfirm = bridge.onQuitConfirm((confirming) => setState({ confirming }));
  const unsubscribeCatalog = registry.subscribe(environmentCatalog.catalogValueAtom, reconcile, {
    immediate: true,
  });
  return () => {
    unsubscribeConfirm();
    unsubscribeCatalog();
    for (const unsubscribe of watched.values()) unsubscribe();
    watched.clear();
  };
}
