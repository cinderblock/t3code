import { msg, T, useGT, Var } from "gt-react";
import { TagIcon } from "lucide-react";

import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { useLabelChoices } from "../../threadFocus";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { SidebarFilterRow } from "./SidebarFilterRow";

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
      title: m(msg("Pick a label to focus on")),
      description: m(msg("Give a project or thread a label, then pick it above the thread list.")),
    });
    return;
  }
  void updateClientSettings({ sidebarFocusEnabled: true });
  toastManager.add({
    id: "sidebar-focus",
    title: m(msg("Focused on {label}", { label: settings.sidebarFocusLabel })),
    timeout: 1500,
  });
}

export interface SidebarFocusState {
  readonly label: string;
  /** Nothing in focus waits for the user, so other threads are showing. */
  readonly bleeding: boolean;
  readonly hiddenCount: number;
}

/** Focus the thread list on one label. Shown once any project or thread has a label. */
export function SidebarFocusBar(props: { readonly focusState: SidebarFocusState | null }) {
  const gt = useGT();
  const labels = useLabelChoices();
  if (labels.length === 0) return null;
  const state = props.focusState;
  const focused = state?.label ?? null;
  return (
    <SidebarFilterRow
      label={gt("Focus on a label")}
      icon={<TagIcon />}
      status={
        state === null ? null : state.bleeding ? (
          <span className="text-info-foreground">
            {gt("clear", { $context: "label focus status: nothing in focus needs you" })}
          </span>
        ) : state.hiddenCount > 0 ? (
          <span className="text-warning-foreground">
            <T>
              <Var>{state.hiddenCount}</Var> hidden
            </T>
          </span>
        ) : null
      }
    >
      <Toggle
        variant="chip"
        size="chip"
        pressed={focused === null}
        aria-label={gt("Show every project")}
        onPressedChange={(pressed) => {
          if (pressed) void updateClientSettings({ sidebarFocusEnabled: false });
        }}
      >
        {gt("All", { $context: "show threads with any label" })}
      </Toggle>
      {labels.map((label) => {
        const active = focused === label;
        return (
          <Toggle
            key={label}
            variant="chip"
            size="chip"
            pressed={active}
            aria-label={
              !active || state === null
                ? gt("Focus on {label}", { label })
                : state.bleeding
                  ? gt("Focused on {label}; nothing there needs you, so other threads show", {
                      label,
                    })
                  : gt("Focused on {label}; {count} other threads hidden", {
                      label,
                      count: state.hiddenCount,
                    })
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
          </Toggle>
        );
      })}
    </SidebarFilterRow>
  );
}
