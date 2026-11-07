import { inboxPriorityGroup } from "./threadInbox.ts";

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
}

export type FocusPlacement = "focus" | "punch-through" | "bleed-through" | "hidden";

const projectKey = (environmentId: string, projectId: string) => `${environmentId}\0${projectId}`;

/** Every label any project carries, sorted, for pickers. */
export function projectLabelChoices(projects: ReadonlyArray<FocusProject>): string[] {
  return [...new Set(projects.flatMap((project) => project.labels ?? []))].sort((a, b) =>
    a.localeCompare(b),
  );
}

/** Whether each thread's project carries the label. */
function makeFocusMembership(
  projects: ReadonlyArray<FocusProject>,
  label: string,
): (thread: FocusThread) => boolean {
  const labelled = new Set(
    projects
      .filter((project) => project.labels?.includes(label) === true)
      .map((project) => projectKey(project.environmentId, project.id)),
  );
  return (thread) => labelled.has(projectKey(thread.environmentId, thread.projectId));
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

export interface ResolvedThreadFocus<T> {
  readonly isVisible: (thread: T) => boolean;
  /** Nothing in focus waits for the user, so other threads are let through. */
  readonly bleeding: boolean;
}

/**
 * `waiting` is the threads that need the user now: the inbox, without threads still working.
 * Focus bleeds through when none of them is in focus. Null when no project carries the label,
 * since focusing on it would hide everything and leave no label to pick to undo it.
 */
export function resolveThreadFocus<T extends FocusThread>(input: {
  readonly focus: ThreadFocus;
  readonly projects: ReadonlyArray<FocusProject>;
  readonly waiting: ReadonlyArray<T>;
}): ResolvedThreadFocus<T> | null {
  if (!input.projects.some((project) => project.labels?.includes(input.focus.label) === true)) {
    return null;
  }
  const inFocus = makeFocusMembership(input.projects, input.focus.label);
  const bleeding = input.focus.bleedThrough && !input.waiting.some(inFocus);
  return {
    bleeding,
    isVisible: (thread) =>
      focusPlacement(thread, inFocus(thread), input.focus, bleeding) !== "hidden",
  };
}
