import {
  createUsageEnvironmentAtoms,
  usageResetsForInstance,
  waitingThreadShelves,
} from "@t3tools/client-runtime/state/quota";
import type { WaitingShelf } from "@t3tools/client-runtime/state/thread-inbox";
import type { SnoozeUsageResets } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { QueuedMessage } from "@t3tools/contracts/queuedMessage";
import type { ServerProvider } from "@t3tools/contracts/server";
import { providersWithLimits } from "@t3tools/shared/usageLimits";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

const threadLatestRunStateAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = key.split("|") as [EnvironmentId, ThreadId];
  // A string, so the trigger fires only when the run's state really moves.
  return Atom.make((get) => {
    const run = get(
      environmentThreadShells.quietThreadShellAtom({ environmentId, threadId }),
    )?.latestRun;
    return run ? `${run.runId}|${run.status}|${run.turnEnded === true}|${run.completedAt}` : null;
  });
});

export const usageEnvironment = createUsageEnvironmentAtoms(connectionAtomRuntime, {
  threadUsageChanged: ({ environmentId, threadId }) =>
    threadLatestRunStateAtom(`${environmentId}|${threadId}`),
});

/**
 * One signed-in account as the meter strip shows it. Several provider
 * instances can share a login; they collapse into one account the same way
 * upstream's Limits tab groups them, by driver and signed-in address, so the
 * strip never shows the same windows twice.
 */
export interface UsageAccountView {
  /** Stable across snapshots: `${driver}:${email}` or the lone instance id. */
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  /** Every instance on this account; queue triggers and history reads use the first. */
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly instanceId: ProviderInstanceId;
  /** The instance's configured name, or the driver id when it has none. */
  readonly label: string;
  readonly email: string | undefined;
  /** Plan as the provider labels it (`Max 20x`), when it says. */
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  /** The freshest limits any instance on the account published. */
  readonly limits: ServerProviderUsageLimits;
}

/** Pure grouping, exported for tests. */
export function groupUsageAccounts(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<UsageAccountView> {
  const accounts = new Map<string, UsageAccountView>();
  for (const provider of providersWithLimits(providers)) {
    const limits = provider.usageLimits;
    if (limits === undefined) continue;
    const email = provider.auth.email?.trim() || undefined;
    const key = email ? `${provider.driver}:${email.toLowerCase()}` : String(provider.instanceId);
    const previous = accounts.get(key);
    if (previous === undefined) {
      accounts.set(key, {
        key,
        driver: provider.driver,
        instanceIds: [provider.instanceId],
        instanceId: provider.instanceId,
        label: provider.displayName?.trim() || String(provider.instanceId),
        email,
        plan: provider.auth.label,
        accentColor: provider.accentColor,
        limits,
      });
      continue;
    }
    const fresher = Date.parse(limits.checkedAt) > Date.parse(previous.limits.checkedAt);
    accounts.set(key, {
      ...previous,
      instanceIds: [...previous.instanceIds, provider.instanceId],
      plan: previous.plan ?? provider.auth.label,
      accentColor: previous.accentColor ?? provider.accentColor,
      limits: fresher ? limits : previous.limits,
    });
  }
  return [...accounts.values()];
}

const EMPTY_ACCOUNTS: ReadonlyArray<UsageAccountView> = [];
const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const EMPTY_QUEUED_MESSAGES: ReadonlyArray<QueuedMessage> = [];

/**
 * Accounts with usage limits on one environment. Reads the raw provider list,
 * not `providersIgnoringCheckedAtAtom`: the strip shows how old the numbers
 * are, so a push that only moves `checkedAt` matters here.
 */
export const usageAccountsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<UsageAccountView> => {
    const accounts = groupUsageAccounts(
      get(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS,
    );
    return accounts.length === 0 ? EMPTY_ACCOUNTS : accounts;
  }).pipe(Atom.withLabel(`web-usage-accounts:${environmentId}`)),
);

/** All queued messages on one environment; each server owns its own queue. */
export const queuedMessagesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<QueuedMessage> => {
    const projection = Option.getOrNull(
      AsyncResult.value(
        get(usageEnvironment.queuedMessagesProjection({ environmentId, input: {} })),
      ),
    );
    return projection?.messages ?? EMPTY_QUEUED_MESSAGES;
  }).pipe(Atom.withLabel(`web-queued-messages:${environmentId}`)),
);

const NO_WAITING_THREADS: ReadonlyMap<string, WaitingShelf> = new Map();

/**
 * The shelf of each thread with an unsent send-later message, by `${environmentId}:${threadId}`,
 * across the comma-joined environment ids. Read by the sidebar's Scheduled and Held placement only.
 */
export const waitingThreadShelvesAtom = Atom.family((environmentIds: string) =>
  Atom.make((get): ReadonlyMap<string, WaitingShelf> => {
    const shelves = environmentIds
      .split(",")
      .filter((environmentId) => environmentId.length > 0)
      .flatMap((environmentId) => [
        ...waitingThreadShelves(
          environmentId,
          get(queuedMessagesAtom(environmentId as EnvironmentId)),
        ),
      ]);
    return shelves.length === 0 ? NO_WAITING_THREADS : new Map(shelves);
  }).pipe(Atom.withLabel(`web-waiting-thread-shelves:${environmentIds}`)),
);

/**
 * Next usage resets for the account a thread runs on, read once when a snooze
 * menu opens rather than subscribed, so sidebar rows don't re-render on every
 * provider probe.
 */
export function readThreadSnoozeUsageResets(thread: {
  readonly environmentId: EnvironmentId;
  readonly modelSelection: { readonly instanceId: string };
  readonly runtime?: { readonly providerInstanceId?: string | null } | null;
}): SnoozeUsageResets {
  return usageResetsForInstance(
    appAtomRegistry.get(serverEnvironment.providersValueAtom(thread.environmentId)) ??
      EMPTY_PROVIDERS,
    thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
  );
}

/** The resets every thread shares, so a bulk snooze wakes them all at the same moment. */
export function commonSnoozeUsageResets(
  resets: ReadonlyArray<SnoozeUsageResets>,
): SnoozeUsageResets {
  const [first, ...rest] = resets;
  if (first === undefined) return {};
  return {
    session: rest.every((entry) => entry.session === first.session) ? first.session : undefined,
    weekly: rest.every((entry) => entry.weekly === first.weekly) ? first.weekly : undefined,
  };
}
