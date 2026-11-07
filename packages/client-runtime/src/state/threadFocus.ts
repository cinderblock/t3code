import type { EnvironmentThreadShell } from "./models.ts";
import { inboxPriorityGroup, isThreadWorking } from "./threadInbox.ts";
import { effectiveBlocked, effectiveSnoozed, type ThreadSnoozeShell } from "./threadSettled.ts";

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

/**
 * A thread's own labels, when it has any, replace its project's labels, so a `personal`
 * thread can live in a `work` project.
 */
function makeFocusMembership(
  projects: ReadonlyArray<FocusProject>,
  label: string,
): (thread: FocusThread) => boolean {
  const labelled = new Set(
    projects
      .filter((project) => project.labels?.includes(label) === true)
      .map((project) => projectKey(project.environmentId, project.id)),
  );
  return (thread) =>
    thread.tags !== undefined && thread.tags.length > 0
      ? thread.tags.includes(label)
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

export interface ResolvedThreadFocus<T> {
  readonly isVisible: (thread: T) => boolean;
  /** Nothing in focus waits for the user, so other threads are let through. */
  readonly bleeding: boolean;
}

/**
 * `threads` is every listed thread; `waiting` the ones that need the user now (see
 * `isWaitingOnUser`). Focus bleeds through when none of those is in focus. Null when nothing
 * carries the label, since focusing on it would hide everything and leave no label to pick
 * to undo it.
 */
export function resolveThreadFocus<T extends FocusThread>(input: {
  readonly focus: ThreadFocus;
  readonly projects: ReadonlyArray<FocusProject>;
  readonly threads: ReadonlyArray<T>;
  readonly waiting: ReadonlyArray<T>;
}): ResolvedThreadFocus<T> | null {
  const { label } = input.focus;
  if (
    !input.projects.some((project) => project.labels?.includes(label) === true) &&
    !input.threads.some((thread) => thread.tags?.includes(label) === true)
  ) {
    return null;
  }
  const inFocus = makeFocusMembership(input.projects, label);
  const bleeding = input.focus.bleedThrough && !input.waiting.some(inFocus);
  return {
    bleeding,
    isVisible: (thread) =>
      focusPlacement(thread, inFocus(thread), input.focus, bleeding) !== "hidden",
  };
}
