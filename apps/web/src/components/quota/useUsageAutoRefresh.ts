import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import { useEffect } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentPresentation } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { usageRefreshDue } from "./usagePresentation";

/** The environment's provider refresh interval in ms; non-positive means off. */
export function useUsageRefreshIntervalMs(environmentId: EnvironmentId): number {
  return useEnvironmentSettings(environmentId, (settings) =>
    Duration.toMillis(
      resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
    ),
  );
}

/**
 * Keeps on-screen meters current: the server only re-probes while a client holds a foreground
 * lease, so a strip left visible on another monitor would go stale. Requests are automatic
 * `refreshUsageLimits` calls, so they join in-flight refreshes and share the five-minute floor.
 */
export function useUsageAutoRefresh(input: {
  readonly environmentId: EnvironmentId;
  readonly checkedMs: number | null;
  readonly nowMs: number;
  readonly refreshIntervalMs: number;
}) {
  const { environmentId, checkedMs, nowMs, refreshIntervalMs } = input;
  const { presentation } = useEnvironmentPresentation(environmentId);
  const connected = presentation?.connection.phase === "connected";
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a server usage refresh when the shown reading goes stale
  useEffect(() => {
    if (!connected || document.visibilityState !== "visible") return;
    if (!usageRefreshDue(checkedMs, nowMs, refreshIntervalMs)) return;
    void refreshUsageLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: {} }),
      true,
    );
  }, [checkedMs, connected, environmentId, nowMs, refreshIntervalMs, refreshProviders]);
}
