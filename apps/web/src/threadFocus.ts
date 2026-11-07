import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  isWaitingOnUser,
  labelChoices,
  resolveThreadFocus,
  type ThreadFocus,
} from "@t3tools/client-runtime/state/thread-focus";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { ClientSettings } from "@t3tools/contracts/settings";

import { useProjects } from "./state/entities";
import { environmentThreadShells } from "./state/threads";

type FocusSettings = Pick<
  ClientSettings,
  | "sidebarFocusEnabled"
  | "sidebarFocusLabel"
  | "sidebarFocusPunchThrough"
  | "sidebarFocusBleedThrough"
>;

export function threadFocusFromSettings(settings: FocusSettings): ThreadFocus | null {
  return settings.sidebarFocusEnabled && settings.sidebarFocusLabel !== null
    ? {
        label: settings.sidebarFocusLabel,
        punchThrough: settings.sidebarFocusPunchThrough,
        bleedThrough: settings.sidebarFocusBleedThrough,
      }
    : null;
}

/**
 * Focus over every thread the sidebar lists in its own row, whatever the sidebar's project or
 * host filter, so the sidebar and notifications agree on what focus hides.
 */
export function resolveListedThreadFocus(
  focus: ThreadFocus,
  projects: ReadonlyArray<EnvironmentProject>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  delegatedUnderParent: ReadonlySet<string>,
) {
  const listed = threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      !isShownUnderParent(
        { environmentId: thread.environmentId, threadId: thread.id },
        thread.lineage,
        delegatedUnderParent,
      ),
  );
  const now = new Date().toISOString();
  return resolveThreadFocus({
    focus,
    projects,
    threads: listed,
    waiting: listed.filter((thread) => isWaitingOnUser(thread, now)),
  });
}

/** Every label on a project or thread, sorted, for pickers and the focus bar. */
export function useLabelChoices(): string[] {
  const projects = useProjects();
  const threadLabels = useAtomValue(environmentThreadShells.threadLabelsAtom);
  return labelChoices(projects, [{ tags: threadLabels }]);
}
