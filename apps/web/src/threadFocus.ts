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

import { getClientSettings, updateClientSettings } from "./hooks/useSettings";
import { useProjects } from "./state/entities";
import { environmentThreadShells } from "./state/threads";

type FocusSettings = Pick<
  ClientSettings,
  | "sidebarFocusEnabled"
  | "sidebarFocusLabel"
  | "sidebarFocusPunchThrough"
  | "sidebarFocusBleedThrough"
  | "sidebarHiddenLabels"
>;

/** What the sidebar's label row filters by: one focused label, and labels to leave out. */
export interface LabelFilter {
  readonly focus: ThreadFocus | null;
  readonly hiddenLabels: ReadonlyArray<string>;
}

export function labelFilterFromSettings(settings: FocusSettings): LabelFilter | null {
  const focus = focusFromSettings(settings);
  const hiddenLabels = settings.sidebarHiddenLabels;
  return focus === null && hiddenLabels.length === 0 ? null : { focus, hiddenLabels };
}

/** Focuses on a label, showing it again if it was hidden. Every label choice ends Your turn. */
export function focusOnLabel(label: string): Promise<void> {
  return updateClientSettings({
    sidebarYourTurnOnly: false,
    sidebarFocusEnabled: true,
    sidebarFocusLabel: label,
    sidebarHiddenLabels: getClientSettings().sidebarHiddenLabels.filter((other) => other !== label),
  });
}

/** Hides threads with a label, or shows them again. Hiding the focused label ends focus. */
export function setLabelHidden(label: string, hidden: boolean): Promise<void> {
  const settings = getClientSettings();
  const others = settings.sidebarHiddenLabels.filter((other) => other !== label);
  return updateClientSettings({
    sidebarYourTurnOnly: false,
    sidebarHiddenLabels: hidden ? [...others, label] : others,
    ...(hidden && settings.sidebarFocusLabel === label ? { sidebarFocusEnabled: false } : {}),
  });
}

function focusFromSettings(settings: FocusSettings): ThreadFocus | null {
  return settings.sidebarFocusEnabled && settings.sidebarFocusLabel !== null
    ? {
        label: settings.sidebarFocusLabel,
        punchThrough: settings.sidebarFocusPunchThrough,
        bleedThrough: settings.sidebarFocusBleedThrough,
      }
    : null;
}

/**
 * The label filter over every thread the sidebar lists in its own row, whatever the sidebar's project or
 * host filter, so the sidebar and notifications agree on what it hides.
 */
export function resolveListedLabelFilter(
  filter: LabelFilter,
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
    ...filter,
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
