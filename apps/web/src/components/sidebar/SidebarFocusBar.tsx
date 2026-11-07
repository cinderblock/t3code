import { projectLabelChoices } from "@t3tools/client-runtime/state/thread-focus";
import { CrosshairIcon } from "lucide-react";

import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { Badge } from "../ui/badge";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";

/** Turns focus on with the last label, or off. */
export function toggleSidebarFocus() {
  const settings = getClientSettings();
  if (settings.sidebarFocusEnabled) {
    void updateClientSettings({ sidebarFocusEnabled: false });
    return;
  }
  if (settings.sidebarFocusLabel === null) {
    toastManager.add({
      type: "info",
      title: "Pick a label to focus on",
      description: "Give a project a label in its settings, then pick it above the thread list.",
    });
    return;
  }
  void updateClientSettings({ sidebarFocusEnabled: true });
  toastManager.add({
    id: "sidebar-focus",
    title: `Focused on ${settings.sidebarFocusLabel}`,
    timeout: 1500,
  });
}

export interface SidebarFocusState {
  readonly label: string;
  /** Nothing in focus waits for the user, so other threads are showing. */
  readonly bleeding: boolean;
  readonly hiddenCount: number;
}

/** Focus the thread list on one project label. Shown once any project has a label. */
export function SidebarFocusBar(props: { readonly focusState: SidebarFocusState | null }) {
  const labels = projectLabelChoices(useProjects());
  if (labels.length === 0) return null;
  const focused = props.focusState?.label ?? null;
  return (
    <div
      role="group"
      aria-label="Focus on a project label"
      className="flex flex-wrap items-center gap-0.5 rounded-lg bg-sidebar-control-surface p-0.5"
    >
      <Toggle
        variant="segmented"
        size="segmented"
        pressed={focused === null}
        aria-label="Show every project"
        onPressedChange={(pressed) => {
          if (pressed) void updateClientSettings({ sidebarFocusEnabled: false });
        }}
      >
        <CrosshairIcon className="size-3.5" aria-hidden />
        All
      </Toggle>
      {labels.map((label) => {
        const active = focused === label;
        const state = active ? props.focusState : null;
        return (
          <Toggle
            key={label}
            variant="segmented"
            size="segmented"
            className="min-w-0 max-w-full"
            pressed={active}
            aria-label={
              state === null
                ? `Focus on ${label}`
                : state.bleeding
                  ? `Focused on ${label}; nothing there needs you, so other threads show`
                  : `Focused on ${label}; ${state.hiddenCount} other threads hidden`
            }
            onPressedChange={(pressed) =>
              void updateClientSettings(
                pressed
                  ? { sidebarFocusEnabled: true, sidebarFocusLabel: label }
                  : { sidebarFocusEnabled: false },
              )
            }
          >
            <span className="min-w-0 truncate">{label}</span>
            {state !== null && state.bleeding ? (
              <Badge size="sm" variant="info">
                clear
              </Badge>
            ) : state !== null && state.hiddenCount > 0 ? (
              <Badge size="sm" variant="warning">
                <span className="tabular-nums">{state.hiddenCount}</span> hidden
              </Badge>
            ) : null}
          </Toggle>
        );
      })}
    </div>
  );
}
