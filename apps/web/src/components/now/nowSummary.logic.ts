import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { inboxPriorityGroup, isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  effectiveBlocked,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";

import { resolveThreadLastVisitedAt, resolveThreadWaitTier } from "../Sidebar.logic";

export type NowSection = "needs-you" | "unread" | "working" | "waiting" | "snoozed";

export const NOW_SECTIONS: ReadonlyArray<NowSection> = [
  "needs-you",
  "unread",
  "working",
  "waiting",
  "snoozed",
];

/** Why a thread sits where it does, in the words a row shows. */
export type NowReason =
  | "approval"
  | "question"
  | "guest"
  | "plan"
  | "done"
  | "failed"
  | "limited"
  | "woke"
  | "working"
  | "waiting"
  | "snoozed";

export interface NowEntry {
  readonly thread: EnvironmentThreadShell;
  readonly key: string;
  readonly reason: NowReason;
  readonly labels: ReadonlyArray<string>;
  /** When the thread entered this state, for "waiting 12m" and ordering. */
  readonly since: string | null;
}

export interface NowLabelCount {
  readonly label: string;
  /** Threads with this label that need the user or have news. */
  readonly attention: number;
}

export interface NowSummary {
  readonly sections: Readonly<Record<NowSection, ReadonlyArray<NowEntry>>>;
  readonly labels: ReadonlyArray<NowLabelCount>;
  readonly attention: number;
}

interface NowProject {
  readonly environmentId: string;
  readonly id: string;
  readonly labels?: ReadonlyArray<string> | undefined;
}

const projectKey = (environmentId: string, projectId: string) => `${environmentId}\0${projectId}`;

/** A thread's own labels replace its project's, as they do for focus. */
function threadLabels(
  thread: EnvironmentThreadShell,
  projectLabels: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyArray<string> {
  if (thread.tags !== undefined && thread.tags.length > 0) return thread.tags;
  return projectLabels.get(projectKey(thread.environmentId, thread.projectId)) ?? [];
}

function classify(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
  now: string,
): { section: NowSection; reason: NowReason; since: string | null } | null {
  const status = resolveThreadListStatus(thread);
  const runtimeAt = thread.runtime?.updatedAt ?? thread.updatedAt;
  if (status === "approval") return { section: "needs-you", reason: "approval", since: runtimeAt };
  if (status === "input") {
    return {
      section: "needs-you",
      reason: "question",
      since: thread.pendingUserInputAt ?? runtimeAt,
    };
  }
  if (status === "request") return { section: "needs-you", reason: "guest", since: runtimeAt };
  // Settled and archived threads are put away; only a request above brings one back here.
  if (thread.settledOverride === "settled") return null;
  if (effectiveSnoozed(thread, { now })) {
    return { section: "snoozed", reason: "snoozed", since: thread.snoozedUntil };
  }
  const working = isThreadWorking(thread);
  if (!working && thread.interactionMode === "plan" && thread.hasActionableProposedPlan) {
    return {
      section: "needs-you",
      reason: "plan",
      since: thread.latestRun?.completedAt ?? runtimeAt,
    };
  }
  if (effectiveBlocked(thread) && !working) {
    return { section: "waiting", reason: "waiting", since: thread.blockedOn?.blockedAt ?? null };
  }
  if (working) {
    return {
      section: "working",
      reason: "working",
      since: thread.runtime?.activityStartedAt ?? thread.latestRun?.startedAt ?? runtimeAt,
    };
  }
  const wokeAt = threadWokeAt(thread, { now });
  if (resolveThreadWaitTier({ ...thread, lastVisitedAt }, wokeAt) !== "unread") return null;
  const completedAt = thread.latestRun?.completedAt ?? runtimeAt;
  if (status === "failed") return { section: "unread", reason: "failed", since: completedAt };
  if (status === "limited") return { section: "unread", reason: "limited", since: completedAt };
  const visited = lastVisitedAt === undefined ? Number.NaN : Date.parse(lastVisitedAt);
  const finished = Date.parse(thread.latestRun?.completedAt ?? "");
  // Woken from a snooze with no new run since the last visit.
  if (wokeAt !== null && !(finished > visited)) {
    return { section: "unread", reason: "woke", since: wokeAt };
  }
  return { section: "unread", reason: "done", since: completedAt };
}

const PRIORITY_RANK = { high: 0, normal: 1, low: 2 } as const;

function sinceMs(entry: NowEntry): number {
  const ms = entry.since === null ? Number.NaN : Date.parse(entry.since);
  return Number.isNaN(ms) ? 0 : ms;
}

function byPriorityThen(compare: (left: NowEntry, right: NowEntry) => number) {
  return (left: NowEntry, right: NowEntry) =>
    PRIORITY_RANK[inboxPriorityGroup(left.thread.priority)] -
      PRIORITY_RANK[inboxPriorityGroup(right.thread.priority)] ||
    compare(left, right) ||
    left.key.localeCompare(right.key);
}

const oldestFirst = (left: NowEntry, right: NowEntry) => sinceMs(left) - sinceMs(right);
const newestFirst = (left: NowEntry, right: NowEntry) => sinceMs(right) - sinceMs(left);

const SECTION_ORDER: Readonly<Record<NowSection, (left: NowEntry, right: NowEntry) => number>> = {
  // The longest wait has held an agent up the longest.
  "needs-you": byPriorityThen(oldestFirst),
  unread: byPriorityThen(newestFirst),
  working: byPriorityThen(oldestFirst),
  waiting: byPriorityThen(oldestFirst),
  // Soonest to wake first.
  snoozed: oldestFirst,
};

/**
 * Sorts every listed thread into what the user should look at now. `label` narrows the
 * sections to threads carrying it; label counts always cover every thread, so the chips
 * show where attention is needed.
 */
export function buildNowSummary(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<NowProject>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  /** Local visit watermarks by thread key, for servers that predate visit tracking. */
  readonly localLastVisitedAt: Readonly<Record<string, string>>;
  readonly label: string | null;
  readonly now: string;
}): NowSummary {
  const projectLabels = new Map(
    input.projects.map(
      (project) => [projectKey(project.environmentId, project.id), project.labels ?? []] as const,
    ),
  );
  const sections: Record<NowSection, NowEntry[]> = {
    "needs-you": [],
    unread: [],
    working: [],
    waiting: [],
    snoozed: [],
  };
  const attentionByLabel = new Map<string, number>();
  let attention = 0;
  for (const thread of filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  })) {
    if (thread.deletedAt !== null) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      input.localLastVisitedAt[key],
    );
    const placed = classify(thread, lastVisitedAt, input.now);
    if (placed === null) continue;
    const labels = threadLabels(thread, projectLabels);
    for (const label of labels) {
      if (!attentionByLabel.has(label)) attentionByLabel.set(label, 0);
    }
    const needsLook = placed.section === "needs-you" || placed.section === "unread";
    if (needsLook) {
      for (const label of labels) attentionByLabel.set(label, attentionByLabel.get(label)! + 1);
    }
    if (input.label !== null && !labels.includes(input.label)) continue;
    if (needsLook) attention += 1;
    sections[placed.section].push({
      thread,
      key,
      reason: placed.reason,
      labels,
      since: placed.since,
    });
  }
  for (const section of NOW_SECTIONS) sections[section].sort(SECTION_ORDER[section]);
  return {
    sections,
    labels: [...attentionByLabel]
      .map(([label, count]) => ({ label, attention: count }))
      .sort((left, right) => left.label.localeCompare(right.label)),
    attention,
  };
}
