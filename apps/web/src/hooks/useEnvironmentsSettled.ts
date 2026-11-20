import { useEffect, useState } from "react";

import { useAllEnvironmentShellsBootstrapped } from "../state/entities";

/**
 * How long the UI will wait for the slowest environment before rendering without it.
 *
 * Long enough that a healthy local backend always wins the race — its shell snapshot arrives
 * in well under a second — and short enough that a wedged environment is a brief pause rather
 * than a dead screen.
 */
export const ENVIRONMENT_SETTLE_GRACE_MS = 2_500;

/**
 * Whether a surface should keep waiting rather than render what it already knows. Waits for
 * environments to report, but only for `graceMs`: a remote that connects and never sends a shell
 * snapshot would otherwise blank surfaces that only needed the local environment forever.
 */
export function shouldWaitForEnvironments(input: {
  readonly bootstrapped: boolean;
  readonly elapsedMs: number;
  readonly graceMs: number;
}): boolean {
  if (input.bootstrapped) {
    return false;
  }
  return input.elapsedMs < input.graceMs;
}

/** Whether the shell has heard enough from its environments to render. */
export function useEnvironmentsSettled(graceMs: number = ENVIRONMENT_SETTLE_GRACE_MS): boolean {
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const [graceElapsed, setGraceElapsed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a wall-clock grace timer ends the wait even if bootstrap never arrives
  useEffect(() => {
    if (bootstrapped || graceElapsed) {
      return;
    }
    const timer = setTimeout(() => setGraceElapsed(true), graceMs);
    return () => clearTimeout(timer);
  }, [bootstrapped, graceElapsed, graceMs]);

  return !shouldWaitForEnvironments({
    bootstrapped,
    elapsedMs: graceElapsed ? graceMs : 0,
    graceMs,
  });
}
