import { useAuth } from "@clerk/react";
import { Link } from "@tanstack/react-router";
import { managedCapabilityDenial } from "@t3tools/contracts";
import {
  parseTrustedHostEntry,
  trustedHostEntryCoversPublicAddresses,
} from "@t3tools/shared/hostClassification";
import { useState } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { LegacyFeaturesSection } from "./SettingsPanels";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { firstManagedDenial, usePrimaryManagedPolicy } from "~/state/managedPolicy";

/** Features still settling in, and legacy behavior kept for people who rely on it. */
export function LabsSettingsPanel() {
  return (
    <SettingsPageContainer>
      <SettingsSection id="beta" title="Beta">
        <BoringSidebarRow />
        <BoringSidebarMultilineRow />
        {/* Clerk is only mounted when this build has T3 Connect. */}
        {hasCloudPublicConfig() ? <GuestLinksRowWithSignIn /> : <GuestLinksRow />}
        <LinkedEnvironmentsRow />
        <PrivateNetworkHttpRow />
        <TrustedHttpHostsRow />
        <SimlockHostsRow />
      </SettingsSection>
      <LegacyFeaturesSection />
    </SettingsPageContainer>
  );
}

function BoringSidebarRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar")}
      description="Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders."
      control={
        <Switch
          checked={settings.boringSidebarEnabled || settings.legacySidebarEnabled}
          // Turning it off also clears the opt-in of the removed legacy sidebar.
          onCheckedChange={(checked) =>
            updateSettings({ boringSidebarEnabled: Boolean(checked), legacySidebarEnabled: false })
          }
          aria-label="Boring sidebar (group by project)"
        />
      }
    />
  );
}

function BoringSidebarMultilineRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar-multiline")}
      description="In the boring sidebar, show folder threads on two lines: the title, then the branch, pull request, and agent."
      control={
        <Switch
          checked={settings.boringSidebarMultilineRows}
          onCheckedChange={(checked) =>
            updateSettings({ boringSidebarMultilineRows: Boolean(checked) })
          }
          aria-label="Two-line folder rows"
        />
      }
    />
  );
}

/** Signed out of T3 Connect, the row offers to sign in instead of its switch. */
function GuestLinksRowWithSignIn() {
  const { isSignedIn } = useAuth();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  // `isSignedIn` is undefined until Clerk loads.
  if (isSignedIn !== false) return <GuestLinksRow />;
  return (
    <SettingsRow
      {...searchableSetting("guest-links")}
      description="Share a thread with a guest who watches it live in their browser and sends messages you approve. Sign in to T3 Connect to use guest links."
      control={
        <Button size="sm" variant="outline" onClick={openAuthPrompt}>
          Sign in
        </Button>
      }
    />
  );
}

function GuestLinksRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const scope = useOptionalSettingsScope();
  const primaryPolicy = usePrimaryManagedPolicy();
  // Guests arrive through T3 Connect, so a policy that turns Connect off turns this off too.
  const connectDenial = firstManagedDenial(
    scope
      ? scope.connectedEnvironments.map((environment) => environment.serverConfig?.managedPolicy)
      : [primaryPolicy],
    (policy) => managedCapabilityDenial(policy, "connect"),
  );
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("guest-links")}
      settingKeys={["guestSharingEnabled"]}
      // Turning guest links off still works without T3 Connect.
      managed={settings.guestSharingEnabled ? undefined : connectDenial}
      description={
        <>
          Share a thread with a guest who watches it live in their browser and sends messages you
          approve. Needs T3 Connect: sign in and link this machine in{" "}
          <Link to="/settings/access" className="underline underline-offset-2">
            Sharing & access
          </Link>
          . While it is off, every guest link stops working.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["guestSharingEnabled"]}
          checked={settings.guestSharingEnabled}
          onCheckedChange={(checked) => updateSettings({ guestSharingEnabled: Boolean(checked) })}
          aria-label="Guest links"
        />
      }
    />
  );
}

function LinkedEnvironmentsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("linked-environments-beta")}
      settingKeys={["linkedEnvironmentsEnabled"]}
      description={
        <>
          Let agents here work on your other machines, and theirs here. Turn it on for each machine,
          then link them in{" "}
          <Link to="/settings/connections" className="underline underline-offset-2">
            Connections
          </Link>
          . While it is off, nothing new starts over a link; tasks already running finish.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["linkedEnvironmentsEnabled"]}
          checked={settings.linkedEnvironmentsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ linkedEnvironmentsEnabled: Boolean(checked) })
          }
          aria-label="Linked environments"
        />
      }
    />
  );
}

function PrivateNetworkHttpRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("linked-environments-private-network-http")}
      settingKeys={["linkedEnvironmentsPrivateNetworkHttp"]}
      description="Let links from this machine use plain http to any private-network address, such as 10.x, 192.168.x or a .local name. The link's credentials then cross that network unencrypted. Prefer https or Tailscale where you can."
      control={
        <ScopedSwitch
          settingKeys={["linkedEnvironmentsPrivateNetworkHttp"]}
          checked={settings.linkedEnvironmentsPrivateNetworkHttp}
          onCheckedChange={(checked) =>
            updateSettings({ linkedEnvironmentsPrivateNetworkHttp: Boolean(checked) })
          }
          aria-label="Allow plain-http links on all private networks"
        />
      }
    />
  );
}

/** One entry per line; blank lines are dropped. */
const reviewTrustedHttpHosts = (text: string) => {
  const entries = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const errors: string[] = [];
  const publicEntries: string[] = [];
  for (const entry of entries) {
    const parsed = parseTrustedHostEntry(entry);
    if ("error" in parsed) errors.push(parsed.error);
    else if (trustedHostEntryCoversPublicAddresses(parsed.entry)) publicEntries.push(entry);
  }
  return { entries, errors, publicEntries };
};

function TrustedHttpHostsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["linkedEnvironmentsTrustedHttpHosts"]);
  const saved = mixed ? "" : settings.linkedEnvironmentsTrustedHttpHosts.join("\n");
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? saved;
  const review = reviewTrustedHttpHosts(text);
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("linked-environments-trusted-http-hosts")}
      settingKeys={["linkedEnvironmentsTrustedHttpHosts"]}
      description="Addresses links from this machine may reach over plain http even with the switch above off. One per line: a range such as 10.100.0.0/16 or fd00::/8, a single IP, or an exact hostname. Each matches the address as written in the link, never what a name resolves to, so a DNS change cannot move this trust to another machine."
    >
      <div className="mt-3 max-w-2xl space-y-1.5 pb-3.5">
        <Textarea
          aria-label="Trusted plain-http addresses"
          rows={3}
          value={text}
          placeholder={
            mixed ? "Mixed. Enter addresses to apply to all selected machines." : "10.100.0.0/16"
          }
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft === null || review.errors.length > 0) return;
            const changed =
              mixed ||
              review.entries.join("\n") !== settings.linkedEnvironmentsTrustedHttpHosts.join("\n");
            setDraft(null);
            if (changed) {
              updateSettings(
                { linkedEnvironmentsTrustedHttpHosts: review.entries },
                { onFailed: () => setDraft(text) },
              );
            }
          }}
        />
        {review.errors.map((error) => (
          <p key={error} className="text-xs text-destructive">
            {error} Not saved.
          </p>
        ))}
        {review.publicEntries.length > 0 ? (
          <p className="text-xs text-warning">
            {review.publicEntries.join(", ")}{" "}
            {review.publicEntries.length === 1 ? "reaches" : "reach"} beyond private networks. A
            link's credentials would cross the internet unencrypted.
          </p>
        ) : null}
      </div>
    </SettingsRow>
  );
}

function SimlockHostsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("simlock-hosts")}
      settingKeys={["simlockDeviceHostsEnabled"]}
      description={
        <>
          Let the Device panel lease simulators and emulators from your own{" "}
          <a
            href="https://incubator.callstack.com/simlock/"
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            Simlock
          </a>{" "}
          pool, added in{" "}
          <Link to="/settings/devices" className="underline underline-offset-2">
            Devices
          </Link>
          . An alpha that may change or break. T3 Code never installs Simlock.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["simlockDeviceHostsEnabled"]}
          checked={settings.simlockDeviceHostsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ simlockDeviceHostsEnabled: Boolean(checked) })
          }
          aria-label="Simlock device hosts"
        />
      }
    />
  );
}
