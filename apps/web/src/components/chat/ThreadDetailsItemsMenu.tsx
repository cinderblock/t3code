import { T, useMessages } from "gt-react";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import {
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "../ui/menu";
import {
  isDefaultThreadDetailsOrder,
  isDefaultThreadDetailsVisibility,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  RESET_THREAD_DETAILS_ITEMS,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

/** Menu body that shows and hides thread details items. The card's context menu and Settings share it. */
export function ThreadDetailsItemsMenuItems() {
  const visibility = useClientSettings(resolveThreadDetailsVisibility);
  const usageCharts = useClientSettings((settings) => settings.threadDetailsUsageCharts);
  const paceRestarts = useClientSettings((settings) => settings.usagePaceRestartsOnReset);
  const order = useClientSettings(resolveThreadDetailsOrder);
  const m = useMessages();
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>
          <T>Show in thread details</T>
        </MenuGroupLabel>
        {THREAD_DETAILS_ITEMS.map((item) => (
          <MenuCheckboxItem
            key={item.id}
            checked={visibility[item.id]}
            onCheckedChange={(checked) =>
              updateClientSettings({
                threadDetailsItems: setThreadDetailsItem(getClientSettings(), item, checked),
              })
            }
          >
            {m(item.label)}
          </MenuCheckboxItem>
        ))}
      </MenuGroup>
      {visibility.usage ? (
        <>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>
              <T>Usage history</T>
            </MenuGroupLabel>
            <MenuRadioGroup
              value={usageCharts}
              onValueChange={(value) => {
                if (value === "on-click" || value === "always")
                  updateClientSettings({ threadDetailsUsageCharts: value });
              }}
            >
              <MenuRadioItem value="on-click">
                <T>On click</T>
              </MenuRadioItem>
              <MenuRadioItem value="always">
                <T>Always shown</T>
              </MenuRadioItem>
            </MenuRadioGroup>
            <MenuCheckboxItem
              checked={paceRestarts}
              onCheckedChange={(checked) =>
                updateClientSettings({ usagePaceRestartsOnReset: checked })
              }
            >
              <T>Restart pace after a reset</T>
            </MenuCheckboxItem>
          </MenuGroup>
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem
        disabled={
          isDefaultThreadDetailsVisibility(visibility, usageCharts, paceRestarts) &&
          isDefaultThreadDetailsOrder(order)
        }
        onClick={() => updateClientSettings(RESET_THREAD_DETAILS_ITEMS)}
      >
        <T>Reset to default</T>
      </MenuItem>
    </>
  );
}
