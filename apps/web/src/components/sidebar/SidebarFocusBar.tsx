import { msg, mSource, T, useGT, Var } from "gt-react";
import { CheckIcon, EyeOffIcon, TagIcon } from "lucide-react";

import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import type { MessageResolver } from "../../i18n/messages";
import { cn, isMacPlatform } from "../../lib/utils";
import { focusOnLabel, setLabelHidden, useLabelChoices } from "../../threadFocus";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SidebarFilterRow } from "./SidebarFilterRow";

/** Turns focus on with the last label, or off. */
export function toggleSidebarFocus(m: MessageResolver = mSource) {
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
  void focusOnLabel(settings.sidebarFocusLabel);
  toastManager.add({
    id: "sidebar-focus",
    title: m(msg`Focused on ${{ label: settings.sidebarFocusLabel }}`),
    timeout: 1500,
  });
}

export interface SidebarFocusState {
  /** The focused label, or null while only hidden labels filter. */
  readonly label: string | null;
  /** Nothing in focus waits for the user, so other threads are showing. */
  readonly bleeding: boolean;
  readonly hiddenCount: number;
}

/** Focus the thread list on one label, or hide labels from it. Shown once any project or thread has a label. */
export function SidebarFocusBar(props: { readonly focusState: SidebarFocusState | null }) {
  const gt = useGT();
  const labels = useLabelChoices();
  const hiddenLabels = useClientSettings((s) => s.sidebarHiddenLabels);
  const showsDone = useClientSettings((s) => s.sidebarLabelFilterShowsDone);
  if (labels.length === 0) return null;
  const state = props.focusState;
  const focused = state?.label ?? null;
  const altKey = isMacPlatform(navigator.platform) ? "Option" : "Alt";
  return (
    <SidebarFilterRow
      label={gt`Filter by label`}
      icon={<TagIcon />}
      status={
        state === null ? null : state.bleeding ? (
          <span className="text-info-foreground">
            {gt({ context: "label focus status: nothing in focus needs you" })`clear`}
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
        pressed={focused === null && !labels.some((label) => hiddenLabels.includes(label))}
        aria-label={gt`Show every project`}
        onPressedChange={(pressed) => {
          if (pressed) {
            void updateClientSettings({ sidebarFocusEnabled: false, sidebarHiddenLabels: [] });
          }
        }}
      >
        {gt({ context: "show threads with any label" })`All`}
      </Toggle>
      {labels.map((label) => {
        const active = focused === label;
        const hidden = hiddenLabels.includes(label);
        return (
          <Tooltip key={label}>
            <TooltipTrigger
              render={
                <Toggle
                  variant="chip"
                  size="chip"
                  pressed={active}
                  aria-label={
                    hidden
                      ? gt`${{ label }} is hidden; show it again`
                      : !active || state === null
                        ? gt`Focus on ${{ label }}`
                        : state.bleeding
                          ? gt`Focused on ${{ label }}; nothing there needs you, so other threads show`
                          : gt`Focused on ${{ label }}; ${{ count: state.hiddenCount }} other threads hidden`
                  }
                  onKeyDown={(event) => {
                    // A keyboard click drops the modifier.
                    if (!event.altKey || event.key !== "Enter") return;
                    event.preventDefault();
                    if (!event.repeat) void setLabelHidden(label, !hidden);
                  }}
                  onPressedChange={(pressed, { event }) => {
                    if (hidden) void setLabelHidden(label, false);
                    else if ("altKey" in event && event.altKey) void setLabelHidden(label, true);
                    else if (pressed) void focusOnLabel(label);
                    else void updateClientSettings({ sidebarFocusEnabled: false });
                  }}
                >
                  {hidden ? <EyeOffIcon aria-hidden className="text-warning-foreground" /> : null}
                  <span className={cn("min-w-0 truncate", hidden && "line-through")}>{label}</span>
                </Toggle>
              }
            />
            <TooltipPopup side="bottom">
              {hidden
                ? gt`Click to show these threads again`
                : active
                  ? gt`Click to stop focusing · ${{ altKey }}-click to hide`
                  : gt`Click to focus · ${{ altKey }}-click to hide`}
            </TooltipPopup>
          </Tooltip>
        );
      })}
      {state === null ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                variant="chip"
                size="chip"
                pressed={showsDone}
                aria-label={gt`Show done threads from every label`}
                onPressedChange={(pressed) =>
                  void updateClientSettings({ sidebarLabelFilterShowsDone: pressed })
                }
              >
                <CheckIcon aria-hidden className="text-success-foreground" />
                {gt({ context: "filter chip: show finished and settled threads" })`Done`}
              </Toggle>
            }
          />
          <TooltipPopup side="bottom">
            {showsDone
              ? gt`Click to filter finished and settled threads too`
              : gt`Click to show finished and settled threads from every label`}
          </TooltipPopup>
        </Tooltip>
      )}
    </SidebarFilterRow>
  );
}
