import type { DesktopPreviewColorScheme, PreviewExternalLinkBehavior } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { Minus, MoreVertical, Plus as PlusIcon, RotateCcw } from "lucide-react";

import type { PreviewExternalLinkOverride } from "~/browser/previewExternalLinkOverrides";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuShortcut,
  MenuRadioGroup,
  MenuRadioItem,
  MenuGroup,
  MenuGroupLabel,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

const COLOR_SCHEME_OPTIONS: ReadonlyArray<{
  value: DesktopPreviewColorScheme;
  label: string;
}> = [
  { value: "system", label: msg("System", { $context: "color scheme" }) },
  { value: "light", label: msg("Light", { $context: "color scheme" }) },
  { value: "dark", label: msg("Dark", { $context: "color scheme" }) },
];

/**
 * The override radio group uses "default" as a real value rather than an
 * absent selection, so the menu always shows which of the three states the
 * tab is in — including "no override, following the setting".
 */
const EXTERNAL_LINK_OVERRIDE_DEFAULT = "default";

const EXTERNAL_LINK_BEHAVIOR_LABELS: Record<PreviewExternalLinkBehavior, string> = {
  "system-browser": msg("Open in system browser"),
  "in-app": msg("Open in preview"),
};

const EXTERNAL_LINK_DEFAULT_LABELS: Record<PreviewExternalLinkBehavior, string> = {
  "system-browser": msg("Use default (open in system browser)"),
  "in-app": msg("Use default (open in preview)"),
};

/** The tab's external-link policy. Only the desktop shell enforces it, so other hosts omit it. */
export interface PreviewMoreMenuExternalLinks {
  /** This tab's exception, or `null` to follow the setting. */
  readonly override: PreviewExternalLinkOverride;
  /** The global setting, shown so "Use default" says what it resolves to. */
  readonly defaultBehavior: PreviewExternalLinkBehavior;
  /** Set or clear this tab's exception. `null` clears it. */
  readonly onOverrideChange: (next: PreviewExternalLinkBehavior | null) => void;
}

export interface PreviewMoreMenuActions {
  readonly hardReload: () => void;
  readonly setColorScheme: (colorScheme: DesktopPreviewColorScheme) => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly resetZoom: () => void;
  readonly clearCookies: () => void;
  readonly clearCache: () => void;
  readonly openDevTools?: () => void;
  readonly toggleNativePictureInPicture?: () => void;
  readonly find?: () => void;
}

interface Props {
  enabled: boolean;
  actions: PreviewMoreMenuActions;
  zoomFactor: number;
  colorScheme: DesktopPreviewColorScheme;
  deviceToolbarVisible: boolean;
  onToggleDeviceToolbar: () => void;
  nativePictureInPicture: boolean;
  profileName: string | undefined;
  externalLinks?: PreviewMoreMenuExternalLinks;
  findShortcutLabel?: string | null;
  move?: { readonly label: string; readonly onMove: () => void };
}

const MenuTriggerButton = () => {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                aria-label={gt("Preview menu")}
              />
            }
          />
        }
      >
        <MoreVertical />
      </TooltipTrigger>
      <TooltipPopup>
        <T context="more actions menu">More</T>
      </TooltipPopup>
    </Tooltip>
  );
};

export function PreviewMoreMenu({
  enabled,
  actions,
  zoomFactor,
  colorScheme,
  deviceToolbarVisible,
  onToggleDeviceToolbar,
  nativePictureInPicture,
  profileName,
  externalLinks,
  findShortcutLabel,
  move,
}: Props) {
  const gt = useGT();
  const m = useMessages();
  const zoomLabel = `${Math.round(zoomFactor * 100)}%`;
  const disabled = !enabled;
  return (
    <Menu>
      <MenuTriggerButton />
      <MenuPopup align="end" sideOffset={6}>
        {actions.find ? (
          <MenuItem onClick={actions.find} disabled={disabled}>
            <T>Find on page</T>
            {findShortcutLabel ? <MenuShortcut>{findShortcutLabel}</MenuShortcut> : null}
          </MenuItem>
        ) : null}
        <MenuItem onClick={actions.hardReload} disabled={disabled}>
          <T>Hard reload</T>
        </MenuItem>
        {actions.openDevTools ? (
          <MenuItem onClick={actions.openDevTools} disabled={disabled}>
            <T>Open DevTools</T>
          </MenuItem>
        ) : null}
        {actions.toggleNativePictureInPicture ? (
          <MenuItem onClick={actions.toggleNativePictureInPicture} disabled={disabled}>
            {nativePictureInPicture
              ? gt("Close separate preview window")
              : gt("Open separate preview window")}
          </MenuItem>
        ) : null}
        {move ? <MenuItem onClick={move.onMove}>{move.label}</MenuItem> : null}
        <MenuItem onClick={onToggleDeviceToolbar} disabled={disabled}>
          {deviceToolbarVisible ? gt("Hide device toolbar") : gt("Show device toolbar")}
        </MenuItem>
        {externalLinks ? (
          <MenuSub>
            <MenuSubTrigger disabled={disabled}>
              <T>External links</T>
            </MenuSubTrigger>
            <MenuSubPopup className="min-w-56">
              <MenuRadioGroup
                value={externalLinks.override ?? EXTERNAL_LINK_OVERRIDE_DEFAULT}
                onValueChange={(value) => {
                  externalLinks.onOverrideChange(
                    value === EXTERNAL_LINK_OVERRIDE_DEFAULT
                      ? null
                      : (value as PreviewExternalLinkBehavior),
                  );
                }}
              >
                <MenuRadioItem value={EXTERNAL_LINK_OVERRIDE_DEFAULT}>
                  {m(EXTERNAL_LINK_DEFAULT_LABELS[externalLinks.defaultBehavior])}
                </MenuRadioItem>
                <MenuRadioItem value="system-browser">
                  {m(EXTERNAL_LINK_BEHAVIOR_LABELS["system-browser"])}
                </MenuRadioItem>
                <MenuRadioItem value="in-app">
                  {m(EXTERNAL_LINK_BEHAVIOR_LABELS["in-app"])}
                </MenuRadioItem>
              </MenuRadioGroup>
              <MenuSeparator />
              {/* Spelled out, not a tooltip: it is easy to read this as "all links" otherwise. */}
              <p className="max-w-56 px-2 py-1.5 text-xs text-muted-foreground">
                <T>
                  Only links to other sites. The address bar and agents always stay in the preview.
                </T>
              </p>
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        <MenuSub>
          <MenuSubTrigger disabled={disabled}>
            <T>Appearance</T>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup
              value={colorScheme}
              onValueChange={(value) => actions.setColorScheme(value as DesktopPreviewColorScheme)}
            >
              {COLOR_SCHEME_OPTIONS.map((option) => (
                <MenuRadioItem key={option.value} value={option.value}>
                  {m(option.label)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        <MenuItem
          closeOnClick={false}
          onClick={(event: React.MouseEvent) => event.preventDefault()}
          className="justify-between"
          disabled={disabled}
        >
          <span>
            <T>Zoom</T>
          </span>
          <span className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon-xs"
              type="button"
              onClick={actions.zoomOut}
              aria-label={gt("Zoom out")}
              disabled={disabled}
            >
              <Minus />
            </Button>
            <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
              {zoomLabel}
            </span>
            <Button
              variant="outline"
              size="icon-xs"
              type="button"
              onClick={actions.zoomIn}
              aria-label={gt("Zoom in")}
              disabled={disabled}
            >
              <PlusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              onClick={actions.resetZoom}
              aria-label={gt("Reset zoom")}
              disabled={disabled}
            >
              <RotateCcw />
            </Button>
          </span>
        </MenuItem>
        <MenuSeparator />
        <MenuGroup>
          {profileName ? (
            <MenuGroupLabel className="max-w-64">
              <span className="block truncate">
                <T>
                  Profile: <Var>{profileName}</Var>
                </T>
              </span>
            </MenuGroupLabel>
          ) : null}
          <MenuItem onClick={actions.clearCookies}>
            <T>Clear cookies</T>
          </MenuItem>
          <MenuItem onClick={actions.clearCache}>
            <T>Clear cache</T>
          </MenuItem>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
