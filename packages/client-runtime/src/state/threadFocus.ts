import type { EnvironmentThreadShell } from "./models.ts";
import { inboxPriorityGroup, isThreadWorking } from "./threadInbox.ts";
import { effectiveBlocked, effectiveSnoozed, type ThreadSnoozeShell } from "./threadSettled.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "./threadStatus.ts";

export interface ThreadFocus {
  readonly label: string;
  /** High-priority threads outside the label still show. */
  readonly punchThrough: boolean;
  /** Other threads show while nothing in focus waits for the user. */
  readonly bleedThrough: boolean;
}

interface FocusProject {
  readonly environmentId: string;
  readonly id: string;
  readonly labels?: ReadonlyArray<string> | undefined;
}

interface FocusThread {
  readonly environmentId: string;
  readonly projectId: string;
  readonly priority?: number | null | undefined;
  /** The thread's own labels. */
  readonly tags?: ReadonlyArray<string> | undefined;
}

export type FocusPlacement = "focus" | "punch-through" | "bleed-through" | "hidden";

const projectKey = (environmentId: string, projectId: string) => `${environmentId}\0${projectId}`;

/** Every label any project or thread carries, sorted, for pickers. */
export function labelChoices(
  projects: ReadonlyArray<FocusProject>,
  threads: ReadonlyArray<Pick<FocusThread, "tags">> = [],
): string[] {
  return [
    ...new Set([
      ...projects.flatMap((project) => project.labels ?? []),
      ...threads.flatMap((thread) => thread.tags ?? []),
    ]),
  ].sort((a, b) => a.localeCompare(b));
}

const sameLabels = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((label) => b.includes(label));

/**
 * Labels are stored per checkout, and a project's checkouts can sit on machines that are offline or
 * run a server without labels. Those are left out rather than blocking the rest: `writable` takes
 * an edit, and `differing` are the ones left out that don't already carry the same labels.
 */
export function resolveProjectLabels<T extends FocusProject>(
  checkouts: ReadonlyArray<T>,
  machines: {
    readonly supportsLabels: (environmentId: T["environmentId"]) => boolean;
    readonly isConnected: (environmentId: T["environmentId"]) => boolean;
  },
) {
  const supporting = checkouts.filter((checkout) =>
    machines.supportsLabels(checkout.environmentId),
  );
  const writable = supporting.filter((checkout) => machines.isConnected(checkout.environmentId));
  const labels = [
    ...new Set(
      (writable.length > 0 ? writable : supporting).flatMap((checkout) => checkout.labels ?? []),
    ),
  ];
  const differing = checkouts.filter(
    (checkout) => !writable.includes(checkout) && !sameLabels(checkout.labels ?? [], labels),
  );
  return { labels, writable, differing };
}

/**
 * A thread's own labels, when it has any, replace its project's labels, so a `personal`
 * thread can live in a `work` project.
 */
function makeLabelMembership(
  projects: ReadonlyArray<FocusProject>,
  labels: ReadonlyArray<string>,
): (thread: FocusThread) => boolean {
  const matches = (own: ReadonlyArray<string> | undefined) =>
    own?.some((label) => labels.includes(label)) === true;
  const labelled = new Set(
    projects
      .filter((project) => matches(project.labels))
      .map((project) => projectKey(project.environmentId, project.id)),
  );
  return (thread) =>
    thread.tags !== undefined && thread.tags.length > 0
      ? matches(thread.tags)
      : labelled.has(projectKey(thread.environmentId, thread.projectId));
}

/**
 * Low priority marks a thread as a distraction, so it stays out even when focus lets others
 * through. Focus threads always show, whatever their priority.
 */
export function focusPlacement(
  thread: FocusThread,
  inFocus: boolean,
  focus: ThreadFocus,
  bleeding: boolean,
): FocusPlacement {
  if (inFocus) return "focus";
  const group = inboxPriorityGroup(thread.priority);
  if (group === "high" && focus.punchThrough) return "punch-through";
  if (group === "low") return "hidden";
  return focus.bleedThrough && bleeding ? "bleed-through" : "hidden";
}

type WaitingThread = ThreadSnoozeShell &
  Parameters<typeof isThreadWorking>[0] &
  Pick<EnvironmentThreadShell, "archivedAt" | "settledOverride" | "pinnedAt" | "blockedOn">;

/** In the inbox and not working: the thread needs the user now. */
export function isWaitingOnUser(thread: WaitingThread, now: string): boolean {
  return (
    thread.archivedAt === null &&
    thread.pinnedAt == null &&
    thread.settledOverride !== "settled" &&
    !effectiveSnoozed(thread, { now }) &&
    !effectiveBlocked(thread) &&
    !isThreadWorking(thread)
  );
}

/** Settled, or finished and not opened since, so its row reads Done. */
export function isDoneThread(
  thread: ThreadListRowStatusInput & Pick<EnvironmentThreadShell, "settledOverride">,
): boolean {
  return (
    thread.settledOverride === "settled" ||
    (hasUnseenCompletion(thread) && resolveThreadListRowStatus(thread) === "ready")
  );
}

export interface ResolvedThreadFocus<T> {
  /** The focused label, or null while only hidden labels filter. */
  readonly label: string | null;
  readonly isVisible: (thread: T) => boolean;
  /** Nothing in focus waits for the user, so other threads are let through. */
  readonly bleeding: boolean;
}

/**
 * `waiting` is the listed threads that need the user (`isWaitingOnUser`); focus bleeds through when
 * none is in focus. A hidden label wins over all but `isExempt`. Focus is off for a label nothing
 * carries, since it would hide everything and leave no label to undo it. Null when nothing filters.
 */
export function resolveThreadFocus<T extends FocusThread>(input: {
  readonly focus: ThreadFocus | null;
  readonly hiddenLabels: ReadonlyArray<string>;
  readonly projects: ReadonlyArray<FocusProject>;
  readonly threads: ReadonlyArray<T>;
  readonly waiting: ReadonlyArray<T>;
  readonly isExempt?: ((thread: T) => boolean) | undefined;
}): ResolvedThreadFocus<T> | null {
  const carried = (label: string) =>
    input.projects.some((project) => project.labels?.includes(label) === true) ||
    input.threads.some((thread) => thread.tags?.includes(label) === true);
  const focus = input.focus !== null && carried(input.focus.label) ? input.focus : null;
  if (focus === null && input.hiddenLabels.length === 0) return null;
  const isExcluded = makeLabelMembership(input.projects, input.hiddenLabels);
  const isExempt = input.isExempt ?? (() => false);
  if (focus === null) {
    return {
      label: null,
      bleeding: false,
      isVisible: (thread) => !isExcluded(thread) || isExempt(thread),
    };
  }
  const inFocus = makeLabelMembership(input.projects, [focus.label]);
  const bleeding =
    focus.bleedThrough && !input.waiting.some((thread) => inFocus(thread) && !isExcluded(thread));
  return {
    label: focus.label,
    bleeding,
    isVisible: (thread) =>
      (!isExcluded(thread) &&
        focusPlacement(thread, inFocus(thread), focus, bleeding) !== "hidden") ||
      isExempt(thread),
  };
}
