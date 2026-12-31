import { msg, mSource, T, useGT, Var } from "gt-react";
import { EyeOffIcon, InboxIcon, TagIcon } from "lucide-react";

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
  if (settings.sidebarFocusEnabled && !settings.sidebarYourTurnOnly) {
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

/** Lists only unread threads waiting for the user, or goes back to the label filter. */
export function toggleYourTurnOnly() {
  void updateClientSettings({ sidebarYourTurnOnly: !getClientSettings().sidebarYourTurnOnly });
}

export interface SidebarFocusState {
  /** The focused label, or null while only hidden labels filter. */
  readonly label: string | null;
  /** Nothing in focus waits for the user, so other threads are showing. */
  readonly bleeding: boolean;
  readonly hiddenCount: number;
}

/**
 * Narrow the thread list to your turn, focus it on one label, or hide labels from it. Shown once
 * any project or thread has a label, and while Your turn is on, so there is always a way back.
 */
export function SidebarFocusBar(props: { readonly focusState: SidebarFocusState | null }) {
  const gt = useGT();
  const labels = useLabelChoices();
  const hiddenLabels = useClientSettings((s) => s.sidebarHiddenLabels);
  const yourTurnOnly = useClientSettings((s) => s.sidebarYourTurnOnly);
  if (labels.length === 0 && !yourTurnOnly) return null;
  const state = props.focusState;
  const focused = state?.label ?? null;
  const altKey = isMacPlatform(navigator.platform) ? "Option" : "Alt";
  return (
    <SidebarFilterRow
      label={gt`Filter threads`}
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
        pressed={
          !yourTurnOnly && focused === null && !labels.some((label) => hiddenLabels.includes(label))
        }
        aria-label={gt`Show every project`}
        onPressedChange={(pressed) => {
          if (pressed) {
            void updateClientSettings({
              sidebarYourTurnOnly: false,
              sidebarFocusEnabled: false,
              sidebarHiddenLabels: [],
            });
          }
        }}
      >
        {gt({ context: "show threads with any label" })`All`}
      </Toggle>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle
              variant="chip"
              size="chip"
              pressed={yourTurnOnly}
              aria-label={gt`Show only unread threads waiting on you`}
              onPressedChange={toggleYourTurnOnly}
            >
              <InboxIcon aria-hidden />
              {gt({ context: "filter chip: unread threads waiting on you" })`Your turn`}
            </Toggle>
          }
        />
        <TooltipPopup side="bottom">
          {yourTurnOnly
            ? gt`Click to go back to the full list`
            : gt`Click to see only unread threads waiting on you, from every label`}
        </TooltipPopup>
      </Tooltip>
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
    </SidebarFilterRow>
  );
}
