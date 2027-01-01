import { backgroundCompactionDescription } from "@t3tools/client-runtime/contract-labels";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react-native";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SIDEBAR_INBOX_SORT_DIRECTIONS,
  type ServerSettingsPatch,
  UsagePaceRestartHours,
} from "@t3tools/contracts/settings";
import { useEnvironmentsWithScope } from "../../state/session";
import { AutoSettleDaysField } from "./components/AutoSettleDaysField";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ComponentProps } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { settingSwitch } from "@t3tools/client-runtime/scoped-switch";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { reviewTrustedHostEntries } from "@t3tools/shared/hostClassification";
import { useState } from "react";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ScopedSwitchRow } from "../../components/ui/ScopedSwitchRow";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { planAutoSettleSettingsSync, type AutoSettleSettings } from "./autoSettleSettingsSync";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";

export function SettingsLabsRouteScreen() {
  const m = useMessages();
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const { environments } = useEnvironments();
  const connected = environments.some(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig != null,
  );

  // Preference load errors resolve to empty preferences, so this only waits out the first read.
  if (!AsyncResult.isSuccess(preferences))
    return <SettingsScreen title={gt`Labs`}>{null}</SettingsScreen>;

  return (
    <SettingsScreen title={gt`Labs`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {preferences.value.labsWarningAccepted ? null : (
          <Notice
            tone="warning"
            icon="exclamationmark.triangle"
            title={gt`These are EXPERIMENTAL features.`}
            message={gt`Things here can break, change and disappear at any point`}
            dismissLabel={gt`Dismiss`}
            onDismiss={() => void savePreferences({ labsWarningAccepted: true })}
          />
        )}
        <MachineBetaSection
          title={gt`Thread groups`}
          icon="square.grid.2x2"
          capability="threadGroups"
          setting="threadGroupsEnabled"
          description={gt`Group related threads together by long-pressing any thread.`}
        />
        <MachineBetaSection
          title={gt`Delete old tool calls`}
          icon="trash"
          capability="deleteOldToolCalls"
          setting="deleteOldToolCalls"
          description={gt`Permanently delete outdated tool calls from old threads.`}
        />
        <MachineBetaSection
          title={gt`Background compaction`}
          icon="arrow.down.right.and.arrow.up.left"
          setting="backgroundCompactionEnabled"
          description={m(backgroundCompactionDescription)}
        />
        <PlainHttpLinksSections />
        {connected ? null : (
          <Text className="px-2 text-sm text-foreground-muted">
            {gt`Connect an environment to try its betas.`}
          </Text>
        )}
        <View className="gap-3">
          <SettingsSection title={gt`REALLY EARLY BE WARNED`}>
            <SettingsSwitchRow
              icon="text.bubble"
              label={gt`Fold background updates`}
              value={preferences.value.foldBackgroundUpdates === true}
              onValueChange={(value) => void savePreferences({ foldBackgroundUpdates: value })}
            />
          </SettingsSection>
          <Text className="px-2 text-sm text-foreground-muted">
            {gt`Collapse short subagent and PR updates once a newer reply arrives.`}
          </Text>
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

const AUTO_SETTLE_DEFAULT_DAYS = DEFAULT_SERVER_SETTINGS.sidebarAutoSettleAfterDays ?? 7;

/**
 * Usage-limit and auto-settle rows. The Threads page owns their writes, so they share its queue
 * with the page's other project overrides, and their project override reset.
 */
export function AutoSettleSettingsRows(props: {
  readonly write: (patch: ServerSettingsPatch) => void;
  readonly pending: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const projectSelected = selectedProjectKey !== null;

  const projectMembers = projectSelected
    ? (selectedProject?.members.map((member) => member.project) ?? [])
    : null;
  const displayTargets = resolveMobileSettingsTargets(
    selectedTargets.filter(supportsSharedSettingsSync),
    projectMembers,
  );
  const pageTargets = resolveMobileSettingsTargets(selectedTargets, projectMembers);
  // The page saves to all its targets, so any read-only one blocks the save.
  const canWriteSettings =
    displayTargets.length > 0 &&
    pageTargets.every((target) => writableEnvironments.has(target.environment.environmentId));
  const reference = displayTargets[0] ?? null;
  const referenceSettings = reference?.settings ?? null;

  if (reference === null || referenceSettings === null) {
    return null;
  }

  const writeToAll = (
    patch: Partial<AutoSettleSettings> & {
      autoResumeLimitedThreads?: boolean;
      snoozeLimitedThreads?: boolean;
      usagePaceGateEnabled?: boolean;
      usagePaceRestartHours?: UsagePaceRestartHours;
      sidebarAutoSettleKeepPullRequests?: boolean;
    },
  ) => props.write(patch);

  const { patch: autoSettlePatch, mismatches } = planAutoSettleSettingsSync(
    {
      environmentId: reference.environment.environmentId,
      projectId: reference.projectId,
      settings: referenceSettings,
    },
    displayTargets.map((target) => ({
      environmentId: target.environment.environmentId,
      projectId: target.projectId,
      label: target.environment.label,
      settings: target.settings,
    })),
  );

  const disabled = !canWriteSettings || props.pending;
  const managed = (...keys: string[]) => managedSettingReason(displayTargets, keys, m);
  const disabledFor = (...keys: string[]) => disabled || managed(...keys) !== undefined;
  const inactiveDays = displayTargets.flatMap(
    ({ settings }) => settings.sidebarAutoSettleAfterDays ?? [],
  );
  /** The first count in use, so turning it on for the rest keeps what is already set. */
  const afterDays = inactiveDays[0] ?? AUTO_SETTLE_DEFAULT_DAYS;
  const settlesInactive = inactiveDays.length === displayTargets.length;
  // An older environment would settle these threads anyway.
  const offersKeepPullRequests =
    inactiveDays.length > 0 &&
    pageTargets.every(
      ({ environment }) =>
        environment.serverConfig.environment.capabilities.threadAutoSettlementScope === true,
    );
  const switchRow = (
    key:
      | "autoResumeLimitedThreads"
      | "snoozeLimitedThreads"
      | "sidebarAutoSettleOnMerge"
      | "sidebarAutoSettleKeepPullRequests",
    icon: ComponentProps<typeof ScopedSwitchRow>["icon"],
    label: string,
    description: string,
  ) => (
    <ScopedSwitchRow
      icon={icon}
      label={label}
      description={description}
      state={{
        ...settingSwitch(displayTargets, (settings) => settings[key], managed(key), m),
        disabled: disabledFor(key),
      }}
      saving={false}
      onChange={(value) => writeToAll({ [key]: value })}
    />
  );

  return (
    <View className="gap-6">
      {!projectSelected ? (
        <SettingsSection
          separated
          title={gt`Usage limits`}
          footer={gt`Snoozed threads continue only if resuming is on. You can cancel a resume in its thread.`}
        >
          {switchRow(
            "autoResumeLimitedThreads",
            "clock",
            gt`Resume threads`,
            gt`When their limits reset`,
          )}
          {switchRow(
            "snoozeLimitedThreads",
            "alarm",
            gt`Snooze threads`,
            gt`Until their limits reset`,
          )}
          <SettingsSwitchRow
            icon="clock"
            label={gt`Hold messages over usage pace`}
            subtitle={gt`Queue sends and auto-resumes when usage exceeds a thread priority's pace cap.`}
            value={uniformMobileSetting(displayTargets, "usagePaceGateEnabled")}
            disabled={disabledFor("usagePaceGateEnabled")}
            onValueChange={(value) => writeToAll({ usagePaceGateEnabled: value })}
          />
          {uniformMobileSetting(displayTargets, "usagePaceGateEnabled") === false ? null : (
            <View className="gap-3 px-4 py-4">
              <View className="gap-1">
                <Text className="text-foreground text-lg android:text-base">
                  <T>Even out usage every</T>
                </Text>
                <Text className="text-sm text-foreground-muted">
                  <T>
                    When a weekly or monthly limit is ahead of pace, spread what is left evenly from
                    there, at most this often. Queued threads then wait hours instead of days.
                  </T>
                </Text>
              </View>
              <View
                pointerEvents={disabledFor("usagePaceRestartHours") ? "none" : "auto"}
                className={disabledFor("usagePaceRestartHours") ? "opacity-[0.45]" : undefined}
              >
                <SegmentedControl
                  variant="card"
                  options={UsagePaceRestartHours.literals.map((hours) => ({
                    value: hours,
                    label: gt`${{ hours }} h`,
                  }))}
                  selected={referenceSettings.usagePaceRestartHours}
                  onSelect={(hours) => writeToAll({ usagePaceRestartHours: hours })}
                />
              </View>
            </View>
          )}
        </SettingsSection>
      ) : null}
      <SettingsSection separated title={gt`Auto-settle`}>
        {switchRow(
          "sidebarAutoSettleOnMerge",
          PullRequestGlyph.merged,
          gt`Merged threads`,
          gt`When the pull request merges`,
        )}
        <ScopedSwitchRow
          icon="clock"
          label={gt`Inactive threads`}
          description={gt`After days without activity`}
          state={{
            ...settingSwitch(
              displayTargets,
              (settings) => settings.sidebarAutoSettleAfterDays !== null,
              managed("sidebarAutoSettleAfterDays"),
              m,
            ),
            disabled: disabledFor("sidebarAutoSettleAfterDays"),
          }}
          saving={false}
          onChange={(on) => writeToAll({ sidebarAutoSettleAfterDays: on ? afterDays : null })}
        />
        {settlesInactive ? (
          <View className="min-h-14 flex-row items-center gap-3 px-4 py-3">
            <View className="size-6" />
            <Text textRole="body" className="flex-1 text-foreground">
              {gt`Inactive days`}
            </Text>
            <AutoSettleDaysField
              value={afterDays}
              disabled={disabledFor("sidebarAutoSettleAfterDays")}
              onValueChange={(value) => writeToAll({ sidebarAutoSettleAfterDays: value })}
            />
          </View>
        ) : null}
        {offersKeepPullRequests
          ? switchRow(
              "sidebarAutoSettleKeepPullRequests",
              PullRequestGlyph.pullRequest,
              gt`Keep threads with a PR`,
              gt`Until it merges or closes`,
            )
          : null}
      </SettingsSection>
      {!props.pending && mismatches.length > 0 ? (
        <SettingsSection title={gt`Across environments`}>
          <View className="gap-3 p-4">
            <Text className="text-base text-foreground">
              <T>Auto-settle defaults differ</T>
            </Text>
            <Text className="text-sm text-foreground-muted">
              {mismatches.map((mismatch) => mismatch.label).join(", ")}
            </Text>
            <Button
              label={gt`Apply auto-settle defaults`}
              tone="secondary"
              disabled={disabledFor("sidebarAutoSettleOnMerge", "sidebarAutoSettleAfterDays")}
              onPress={() => writeToAll(autoSettlePatch)}
            />
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}

export function SidebarSettings() {
  const gt = useGT();
  const messages = useMessages();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const workingShelfEnabled =
    AsyncResult.isSuccess(preferences) && preferences.value.workingShelfEnabled !== false;
  const scheduledMessagesWorking =
    AsyncResult.isSuccess(preferences) && preferences.value.scheduledMessagesWorking !== false;
  const inboxSortDirections =
    (AsyncResult.isSuccess(preferences) ? preferences.value.inboxSortDirections : undefined) ??
    DEFAULT_SIDEBAR_INBOX_SORT_DIRECTIONS;
  const boringSidebarEnabled =
    AsyncResult.isSuccess(preferences) && preferences.value.boringSidebarEnabled === true;

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Sidebar`}>
        <SettingsSwitchRow
          icon="bolt.circle"
          label={gt`Working section`}
          value={workingShelfEnabled}
          onValueChange={(value) => {
            void savePreferences({ workingShelfEnabled: value });
          }}
        />
        {workingShelfEnabled ? (
          <SettingsSwitchRow
            icon="clock"
            label={gt`Send-later messages count as working`}
            subtitle={gt`Threads with a message waiting to send later stay in Working. They never hold off a restart or update.`}
            value={scheduledMessagesWorking}
            onValueChange={(value) => savePreferences({ scheduledMessagesWorking: value })}
          />
        ) : null}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          Fold working and monitoring threads into a Working section. They return to the top of the
          list when they need you. While this is on, active threads are ordered by priority, then by
          time, and cannot be moved.
        </T>
      </Text>
      {workingShelfEnabled
        ? INBOX_ORDER_GROUPS.map(({ group, title }) => (
            <SettingsSection key={group} title={messages(title)}>
              {INBOX_SORT_DIRECTION_CHOICES.map(({ direction, label }, index) => (
                <SettingsChoiceRow
                  key={direction}
                  label={messages(label)}
                  selected={inboxSortDirections[group] === direction}
                  separated={index > 0}
                  onPress={() =>
                    savePreferences({
                      transform: (current) => ({
                        inboxSortDirections: {
                          ...(current.inboxSortDirections ?? DEFAULT_SIDEBAR_INBOX_SORT_DIRECTIONS),
                          [group]: direction,
                        },
                      }),
                    })
                  }
                />
              ))}
            </SettingsSection>
          ))
        : null}
      <SettingsSection>
        <SettingsSwitchRow
          icon="folder"
          label={gt`Boring sidebar (group by project)`}
          value={boringSidebarEnabled}
          onValueChange={(value) => {
            void savePreferences({ boringSidebarEnabled: value });
          }}
        />
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        {gt`Organize threads into project folders, similar to ${{ claudeCode: "Claude Code" }} and ${{ codex: "Codex" }}.`}
      </Text>
    </View>
  );
}

export function NewThreadSettingsSection() {
  const gt = useGT();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const useLastProject =
    AsyncResult.isSuccess(preferences) && preferences.value.useLastProjectForNewThreads !== false;

  return (
    <SettingsSection title={gt`New threads`}>
      <SettingsSwitchRow
        icon="square.and.pencil"
        label={gt`Use last project`}
        subtitle={gt`Start new threads in the last project you used on this device.`}
        value={useLastProject}
        onValueChange={(value) => {
          void savePreferences({ useLastProjectForNewThreads: value });
        }}
      />
    </SettingsSection>
  );
}
const INBOX_ORDER_GROUPS = [
  { group: "high", title: msg("High priority order") },
  { group: "normal", title: msg("Normal priority order") },
  { group: "low", title: msg("Low priority order") },
] as const;
const INBOX_SORT_DIRECTION_CHOICES = [
  { direction: "oldest_first", label: msg("Oldest waiting first") },
  { direction: "newest_first", label: msg("Newest first") },
] as const;

type MachineBetaSetting =
  | "deleteOldToolCalls"
  | "threadGroupsEnabled"
  | "backgroundCompactionEnabled";

/** One switch per connected machine that offers the beta, since each machine's own setting decides. */
function MachineBetaSection({
  title,
  icon,
  capability,
  setting,
  description,
}: {
  readonly title: string;
  readonly icon: ComponentProps<typeof SettingsSwitchRow>["icon"];
  readonly capability?: "deleteOldToolCalls" | "threadGroups";
  readonly setting: MachineBetaSetting;
  readonly description: string;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig != null &&
      (capability === undefined ||
        environment.serverConfig.environment.capabilities[capability] === true),
  );
  const writable = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `${setting} beta update`,
    reportFailure: true,
  });
  if (supported.length === 0) return null;
  return (
    <View className="gap-3">
      <SettingsSection title={gt`Beta: ${{ feature: title }}`}>
        {supported.map((environment) => {
          const policy = environment.serverConfig?.managedPolicy;
          const managed = isManagedSettingPath(policy, setting);
          return (
            <SettingsSwitchRow
              key={environment.environmentId}
              icon={icon}
              label={environment.label}
              {...(managed
                ? {
                    subtitle: gt`Managed by ${{ organization: policy?.organization }}.`,
                  }
                : {})}
              value={environment.serverConfig?.settings[setting] === true}
              disabled={managed || !writable.has(environment.environmentId)}
              onValueChange={(value) =>
                void updateSettings({
                  environmentId: environment.environmentId,
                  input: {
                    patch: { [setting]: value },
                  },
                })
              }
            />
          );
        })}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">{description}</Text>
    </View>
  );
}

/** Plain-http link settings for each connected machine that can link environments. */
function PlainHttpLinksSections() {
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.peerLinks === true,
  );
  const writable = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "plain-http links update",
    reportFailure: true,
  });
  return supported.map((environment) => (
    <PlainHttpLinksSettings
      key={environment.environmentId}
      environment={environment}
      writable={writable.has(environment.environmentId)}
      update={(patch) =>
        void updateSettings({ environmentId: environment.environmentId, input: { patch } })
      }
    />
  ));
}

/** Which plain-http addresses links from one machine may use; the linking side enforces it. */
function PlainHttpLinksSettings(props: {
  readonly environment: ReturnType<typeof useEnvironments>["environments"][number];
  readonly writable: boolean;
  readonly update: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const settings = props.environment.serverConfig?.settings;
  const policy = props.environment.serverConfig?.managedPolicy;
  const switchManaged = isManagedSettingPath(policy, "linkedEnvironmentsPrivateNetworkHttp");
  const listManaged = isManagedSettingPath(policy, "linkedEnvironmentsTrustedHttpHosts");
  const saved = (settings?.linkedEnvironmentsTrustedHttpHosts ?? []).join("\n");
  const [draft, setDraft] = useState<string | null>(null);
  const review = reviewTrustedHostEntries(draft ?? saved);
  return (
    <View className="gap-3">
      <SettingsSection title={gt`Plain-http links from ${{ machine: props.environment.label }}`}>
        <SettingsSwitchRow
          icon="wifi"
          label={gt`All private networks`}
          {...(switchManaged
            ? {
                subtitle: gt`Managed by ${{ organization: policy?.organization }}.`,
              }
            : {})}
          value={settings?.linkedEnvironmentsPrivateNetworkHttp === true}
          disabled={switchManaged || !props.writable}
          onValueChange={(value) => props.update({ linkedEnvironmentsPrivateNetworkHttp: value })}
        />
        <View className="gap-2 border-t border-border-subtle px-4 py-3">
          <Text className="text-sm text-foreground-muted">
            <T>Trusted plain-http addresses</T>
          </Text>
          <AppTextInput
            key={saved}
            accessibilityLabel={gt`Trusted plain-http addresses`}
            defaultValue={saved}
            placeholder="192.0.2.0/24"
            editable={!listManaged && props.writable}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            className="min-h-20 rounded-xl px-3 py-2 text-base text-foreground"
            onChangeText={setDraft}
            onEndEditing={() => {
              if (draft === null || review.errors.length > 0) return;
              setDraft(null);
              if (review.entries.join("\n") !== saved) {
                props.update({ linkedEnvironmentsTrustedHttpHosts: review.entries });
              }
            }}
          />
          {review.errors.map((error) => (
            <Text key={error} className="text-sm text-danger-foreground">
              <T>
                <Var>{error}</Var> Not saved.
              </T>
            </Text>
          ))}
          {review.expanded.map((note) => (
            <Text key={note} className="text-sm text-foreground-muted">
              {note}
            </Text>
          ))}
          {review.publicEntries.length > 0 ? (
            <Text className="text-sm text-warning-foreground">
              {gt`${plural(
                { count: review.publicEntries.length },
                {
                  one: part`${{ entries: review.publicEntries.join(", ") }} reaches`,
                  other: part`${{ entries: review.publicEntries.join(", ") }} reach`,
                },
              )} beyond private networks. A link's credentials would cross the internet unencrypted.`}
            </Text>
          ) : null}
        </View>
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          Links send their credentials unencrypted over plain http, so it is allowed only to
          loopback, Tailscale, LAN addresses (10.x, 172.16-31.x, 192.168.x), and what you allow
          here. One address per line: a range such as 192.0.2.0/24, a single IP, or an exact
          hostname. Each matches the address as written in the link, never what a name resolves to.
          Prefer https or Tailscale where you can.
        </T>
      </Text>
    </View>
  );
}
