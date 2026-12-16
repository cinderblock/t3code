import {
  DEFAULT_USAGE_PACE_CAPS,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  evaluateUsagePaceGate,
  paceCapForPriority,
  resolvePaceAccount,
} from "@t3tools/shared/usagePaceGate";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";

/** Minimum spacing between pace-gated starts on the same account while work is still running. */
const USAGE_PACE_COOLDOWN_MS = 5 * 60_000;
/** Minimum spacing between probe refreshes requested while waiting on fresh or missing usage. */
const USAGE_PACE_REFRESH_MIN_INTERVAL_MS = 60_000;
/** Periodic refresh cadence while holding messages over pace with no client polling. */
const USAGE_PACE_OVER_PACE_POLL_MS = 5 * 60_000;
const PRIORITY_YIELD_MS = 5_000;
/**
 * Within this many points of the cap, readings can't yet show what running work will spend, so
 * the next start waits for it to finish instead of for the cooldown timer.
 */
const NEAR_CAP_HEADROOM_PERCENT = 2;
// Drops a source's waiting priority if it stops reporting, preventing deadlock.
const WAITING_TTL_MS = 60_000;

export interface AccountRunActivity {
  readonly activeCount: number;
  readonly latestCompletedAtMs: number | null;
}

export type ReadAccountRunActivity = (
  instanceIds: ReadonlyArray<ProviderInstanceId>,
  sinceMs: number,
) => Effect.Effect<AccountRunActivity>;

export type UsagePaceDeferralReason =
  | "over-pace"
  | "usage-unavailable"
  | "usage-stale"
  | "cooldown"
  | "awaiting-fresh-usage"
  | "priority-yield";

/** True when a deferral is account-level contention (not model-specific over-pace or missing quota). */
export function isAccountContentionDeferral(reason: UsagePaceDeferralReason): boolean {
  return reason === "cooldown" || reason === "awaiting-fresh-usage" || reason === "priority-yield";
}

export type UsagePaceSlot =
  | {
      readonly acquired: true;
      readonly token: number | null;
      readonly accountKey: string | null;
    }
  | {
      readonly acquired: false;
      readonly reason: UsagePaceDeferralReason;
      readonly nextCheckAtMs: number;
      readonly accountKey: string | null;
    };

export interface UsagePaceAcquireInput {
  readonly source: string;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly model?: string | null | undefined;
  readonly priority: number;
}

interface AccountPaceState {
  readonly lastStartAtMs: number;
  readonly token: number;
  readonly previousLastStartAtMs: number | null;
}

interface WaitingEntry {
  readonly priority: number;
  readonly updatedAtMs: number;
}

interface PacerState {
  readonly accounts: ReadonlyMap<string, AccountPaceState>;
  readonly waiting: ReadonlyMap<string, ReadonlyMap<string, WaitingEntry>>;
  readonly nextToken: number;
}

/**
 * Gates queued messages and usage-limit auto-resumes against each thread priority's usage-pace
 * cap, spacing starts per provider account with a 5-minute cooldown (or early release once all
 * active runs on that account finish; near the cap, only that) and requiring a fresh usage
 * reading before the next start.
 */
export class UsagePacePacer extends Context.Service<
  UsagePacePacer,
  {
    /** Records the highest waiting priority per account for `source`. */
    readonly setWaitingPriorities: (
      source: string,
      prioritiesByAccount: ReadonlyMap<string, number>,
    ) => Effect.Effect<void>;
    readonly tryAcquire: (input: UsagePaceAcquireInput) => Effect.Effect<UsagePaceSlot>;
    /** Records an override start (e.g. Send now) so unattended work respects cooldown on this account. */
    readonly recordStart: (instanceId: ProviderInstanceId | undefined) => Effect.Effect<void>;
    /** Undoes a slot whose dispatch never started a run, if no newer slot replaced it. */
    readonly release: (token: number) => Effect.Effect<void>;
  }
>()("t3/scheduling/UsagePacePacer") {}

const makeSqlActivityReader = (sql: SqlClient.SqlClient): ReadAccountRunActivity =>
  Effect.fnUntraced(function* (instanceIds, sinceMs) {
    if (instanceIds.length === 0) {
      return { activeCount: 0, latestCompletedAtMs: null };
    }
    const sinceIso = DateTime.formatIso(DateTime.makeUnsafe(sinceMs));
    const read = Effect.gen(function* () {
      const rows = yield* sql<{
        readonly active_count: number;
        readonly latest_completed_at: string | null;
      }>`
        SELECT
          COALESCE(SUM(CASE
            WHEN status IN ('preparing', 'starting', 'running', 'waiting') THEN 1 ELSE 0
          END), 0) AS "active_count",
          MAX(CASE
            WHEN status IN ('completed', 'failed', 'cancelled', 'interrupted', 'rolled_back')
              AND completed_at IS NOT NULL
              AND completed_at >= ${sinceIso}
            THEN completed_at
            ELSE NULL
          END) AS "latest_completed_at"
        FROM orchestration_v2_projection_runs
        WHERE ${sql.in("provider_instance_id", [...instanceIds])}
      `;
      const activeCount = Number(rows[0]?.active_count ?? 0);
      const latestRaw = rows[0]?.latest_completed_at ?? null;
      const latestParsed = latestRaw === null ? Number.NaN : Date.parse(latestRaw);
      return {
        activeCount,
        latestCompletedAtMs: Number.isFinite(latestParsed) ? latestParsed : null,
      };
    });
    // Conservatively assume a run is active on SQL error so a failed read never skips cooldown.
    return yield* read.pipe(
      Effect.catchCause(() => Effect.succeed({ activeCount: 1, latestCompletedAtMs: null })),
    );
  });

const defaultNoSqlActivity: ReadAccountRunActivity = () =>
  Effect.succeed({ activeCount: 1, latestCompletedAtMs: null });

const makeWithActivity = Effect.fnUntraced(function* (
  readActivityOverride?: ReadAccountRunActivity,
) {
  const providerRegistry = yield* ProviderRegistry;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const maybeSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const readActivity: ReadAccountRunActivity =
    readActivityOverride ??
    Option.match(maybeSql, {
      onNone: () => defaultNoSqlActivity,
      onSome: (sql) => makeSqlActivityReader(sql),
    });
  const scope = yield* Effect.acquireRelease(Scope.make(), (s) => Scope.close(s, Exit.void));

  const state = yield* Ref.make<PacerState>({
    accounts: new Map(),
    waiting: new Map(),
    nextToken: 0,
  });
  const refreshing = new Set<string>();
  const refreshRequestedAt = new Map<string, number>();

  const maybeRefreshInstance = Effect.fnUntraced(function* (
    instanceId: ProviderInstanceId,
    nowMs: number,
    minIntervalMs: number,
    lastCheckedMs: number | null,
  ) {
    if (refreshing.has(instanceId)) return;
    const lastMs = Math.max(lastCheckedMs ?? 0, refreshRequestedAt.get(instanceId) ?? 0);
    if (nowMs - lastMs < minIntervalMs) return;
    refreshing.add(instanceId);
    refreshRequestedAt.set(instanceId, nowMs);
    yield* Effect.suspend(() => providerRegistry.refreshUsageLimits(instanceId)).pipe(
      Effect.ignoreCause,
      Effect.ensuring(Effect.sync(() => refreshing.delete(instanceId))),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  });

  const setWaitingPriorities: UsagePacePacer["Service"]["setWaitingPriorities"] = Effect.fnUntraced(
    function* (source, prioritiesByAccount) {
      const nowMs = yield* Clock.currentTimeMillis;
      yield* Ref.update(state, (current) => {
        const waiting = new Map(current.waiting);
        if (prioritiesByAccount.size === 0) {
          waiting.delete(source);
        } else {
          const entries = new Map<string, WaitingEntry>();
          for (const [accountKey, priority] of prioritiesByAccount) {
            entries.set(accountKey, { priority, updatedAtMs: nowMs });
          }
          waiting.set(source, entries);
        }
        return { ...current, waiting };
      });
    },
  );

  const tryAcquire: UsagePacePacer["Service"]["tryAcquire"] = Effect.fnUntraced(function* (input) {
    const paceSettings = yield* settingsService.getSettings.pipe(
      Effect.map((serverSettings) => ({
        usagePaceGateEnabled: serverSettings.usagePaceGateEnabled ?? true,
        usagePaceCaps: serverSettings.usagePaceCaps ?? DEFAULT_USAGE_PACE_CAPS,
      })),
      Effect.catchCause(() =>
        Effect.succeed({
          usagePaceGateEnabled: true,
          usagePaceCaps: DEFAULT_USAGE_PACE_CAPS,
        }),
      ),
    );
    if (paceCapForPriority(input.priority, paceSettings) === null) {
      return { acquired: true, token: null, accountKey: null } satisfies UsagePaceSlot;
    }
    const providers: ReadonlyArray<ServerProvider> = yield* providerRegistry.getProviders;
    const nowMs = yield* Clock.currentTimeMillis;
    const account = resolvePaceAccount(providers, input.instanceId);
    const decision = evaluateUsagePaceGate({
      providers,
      instanceId: input.instanceId,
      model: input.model,
      priority: input.priority,
      nowMs,
      settings: paceSettings,
    });
    if (decision.status === "allow" && decision.reason !== "under-pace") {
      return {
        acquired: true,
        token: null,
        accountKey: account?.accountKey ?? null,
      } satisfies UsagePaceSlot;
    }
    if (decision.status === "hold") {
      const checkedMs =
        account?.limits?.checkedAt !== undefined ? Date.parse(account.limits.checkedAt) : NaN;
      const lastCheckedMs = Number.isFinite(checkedMs) ? checkedMs : null;
      if (input.instanceId !== undefined) {
        const minInterval =
          decision.reason === "over-pace"
            ? USAGE_PACE_OVER_PACE_POLL_MS
            : USAGE_PACE_REFRESH_MIN_INTERVAL_MS;
        yield* maybeRefreshInstance(input.instanceId, nowMs, minInterval, lastCheckedMs);
      }
      return {
        acquired: false,
        reason: decision.reason,
        nextCheckAtMs:
          nowMs +
          (decision.reason === "over-pace"
            ? USAGE_PACE_OVER_PACE_POLL_MS
            : USAGE_PACE_REFRESH_MIN_INTERVAL_MS),
        accountKey: account?.accountKey ?? null,
      } satisfies UsagePaceSlot;
    }

    // decision.status === "allow" && decision.reason === "under-pace"
    if (account === null) {
      return { acquired: true, token: null, accountKey: null } satisfies UsagePaceSlot;
    }
    const { accountKey, instanceIds } = account;
    const checkedAtMs = decision.checkedAtMs;
    const currentSnapshot = yield* Ref.get(state);
    const existing = currentSnapshot.accounts.get(accountKey);
    let activity: AccountRunActivity | null = null;
    if (existing !== undefined) {
      const cooldownEndsAtMs = existing.lastStartAtMs + USAGE_PACE_COOLDOWN_MS;
      activity = yield* readActivity(instanceIds, existing.lastStartAtMs);
      const allRunsSettled =
        activity.activeCount === 0 &&
        activity.latestCompletedAtMs !== null &&
        activity.latestCompletedAtMs >= existing.lastStartAtMs;
      const nearCap = decision.headroomPercent < NEAR_CAP_HEADROOM_PERCENT;
      const cooldownSatisfied = allRunsSettled || (!nearCap && nowMs >= cooldownEndsAtMs);
      if (!cooldownSatisfied) {
        return {
          acquired: false,
          reason: "cooldown",
          nextCheckAtMs: nearCap
            ? Math.max(cooldownEndsAtMs, nowMs + USAGE_PACE_REFRESH_MIN_INTERVAL_MS)
            : cooldownEndsAtMs,
          accountKey,
        } satisfies UsagePaceSlot;
      }
      const requiredFreshAfterMs = allRunsSettled
        ? Math.max(existing.lastStartAtMs, activity.latestCompletedAtMs!)
        : existing.lastStartAtMs;
      if (checkedAtMs <= requiredFreshAfterMs) {
        if (input.instanceId !== undefined) {
          yield* maybeRefreshInstance(
            input.instanceId,
            nowMs,
            USAGE_PACE_REFRESH_MIN_INTERVAL_MS,
            null,
          );
        }
        return {
          acquired: false,
          reason: "awaiting-fresh-usage",
          nextCheckAtMs: nowMs + USAGE_PACE_REFRESH_MIN_INTERVAL_MS,
          accountKey,
        } satisfies UsagePaceSlot;
      }
    }

    return yield* Ref.modify(state, (current): readonly [UsagePaceSlot, PacerState] => {
      // Re-check against concurrent acquisition on the same account.
      const latest = current.accounts.get(accountKey);
      if (latest !== undefined && latest.token !== existing?.token) {
        return [
          {
            acquired: false,
            reason: "cooldown",
            nextCheckAtMs: latest.lastStartAtMs + USAGE_PACE_COOLDOWN_MS,
            accountKey,
          },
          current,
        ];
      }
      for (const [otherSource, otherAccounts] of current.waiting) {
        if (otherSource === input.source) continue;
        const entry = otherAccounts.get(accountKey);
        if (
          entry !== undefined &&
          nowMs - entry.updatedAtMs <= WAITING_TTL_MS &&
          entry.priority > input.priority
        ) {
          return [
            {
              acquired: false,
              reason: "priority-yield",
              nextCheckAtMs: nowMs + PRIORITY_YIELD_MS,
              accountKey,
            },
            current,
          ];
        }
      }
      const token = current.nextToken + 1;
      const accounts = new Map(current.accounts);
      accounts.set(accountKey, {
        lastStartAtMs: nowMs,
        token,
        previousLastStartAtMs: latest?.lastStartAtMs ?? null,
      });
      return [
        { acquired: true, token, accountKey },
        { ...current, accounts, nextToken: token },
      ];
    });
  });

  const recordStart: UsagePacePacer["Service"]["recordStart"] = Effect.fnUntraced(
    function* (instanceId) {
      if (instanceId === undefined) return;
      const providers = yield* providerRegistry.getProviders.pipe(
        Effect.catchCause(() => Effect.succeed([])),
      );
      const account = resolvePaceAccount(providers, instanceId);
      if (account === null) return;
      const nowMs = yield* Clock.currentTimeMillis;
      yield* Ref.update(state, (current) => {
        const token = current.nextToken + 1;
        const latest = current.accounts.get(account.accountKey);
        const accounts = new Map(current.accounts);
        accounts.set(account.accountKey, {
          lastStartAtMs: nowMs,
          token,
          previousLastStartAtMs: latest?.lastStartAtMs ?? null,
        });
        return { ...current, accounts, nextToken: token };
      });
    },
  );

  const release: UsagePacePacer["Service"]["release"] = Effect.fnUntraced(function* (token) {
    yield* Ref.update(state, (current) => {
      let changed = false;
      const accounts = new Map(current.accounts);
      for (const [accountKey, entry] of accounts) {
        if (entry.token !== token) continue;
        changed = true;
        if (entry.previousLastStartAtMs === null) {
          accounts.delete(accountKey);
        } else {
          accounts.set(accountKey, {
            ...entry,
            lastStartAtMs: entry.previousLastStartAtMs,
          });
        }
      }
      return changed ? { ...current, accounts } : current;
    });
  });

  return UsagePacePacer.of({ setWaitingPriorities, tryAcquire, recordStart, release });
});

export const layer = Layer.effect(UsagePacePacer, makeWithActivity());

export const layerWithActivity = (readActivity: ReadAccountRunActivity) =>
  Layer.effect(UsagePacePacer, makeWithActivity(readActivity));
