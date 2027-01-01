import { scopeBlockerRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadBlockUntil } from "@t3tools/contracts/orchestrationV2";
import type { QueuedMessageTrigger } from "@t3tools/contracts/queuedMessage";
import { msg, mSource, T, useGT, Var } from "gt-react";
import { useState } from "react";
import { type MessageResolver } from "../../i18n/messages";
import type { UsageAccountView } from "../../state/quota";
import {
  accountWindowIdForKind,
  isWeeklyTriggerWindow,
  sendLaterWindowKinds,
} from "../quota/usagePresentation";
import { AwaitedThreadPicker, AwaitedUntilToggle } from "../BlockThreadDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const DEFAULT_HEADROOM_PERCENT = 20;
const DEFAULT_HEADROOM_LEAD_MINUTES = 60;

type TriggerChoice = "pace" | "session-reset" | "weekly-reset" | "at" | "headroom" | "thread";
type HeadroomWindowChoice = "session" | "weekly";
type WindowKinds = { readonly session: boolean; readonly weekly: boolean };

const NO_WINDOWS: WindowKinds = { session: false, weekly: false };

/**
 * Resolve which usage account a queued message should be bound to: the
 * account whose provider instances include the composer's current instance,
 * falling back to the first known account.
 */
function resolveQueuedMessageAccount(
  accounts: ReadonlyArray<UsageAccountView>,
  preferredInstanceId: string | null,
): UsageAccountView | null {
  const preferred = preferredInstanceId
    ? accounts.find((account) =>
        account.instanceIds.some((instanceId) => instanceId === preferredInstanceId),
      )
    : undefined;
  return preferred ?? accounts[0] ?? null;
}

type TriggerWindowKind = "session" | "weekly" | "monthly" | null;

function triggerWindowKind(windowId: string): TriggerWindowKind {
  if (windowId === "five_hour" || windowId.startsWith("session")) return "session";
  if (windowId.startsWith("seven_day") || windowId.startsWith("weekly")) return "weekly";
  if (windowId.startsWith("monthly")) return "monthly";
  return null;
}

/** Human description of a queued message trigger for list rows. */
export function describeQueuedMessageTrigger(
  trigger: QueuedMessageTrigger,
  resolve: MessageResolver = mSource,
): string {
  switch (trigger.type) {
    case "at": {
      const parsed = new Date(trigger.at);
      if (Number.isNaN(parsed.getTime())) {
        return resolve(msg("Sends at a scheduled time"));
      }
      const time = parsed.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
      return resolve(msg`Sends at ${{ time }}`);
    }
    case "window-reset":
      switch (triggerWindowKind(trigger.windowId)) {
        case "session":
          return resolve(msg("Sends when the 5-hour window resets"));
        case "weekly":
          return resolve(msg("Sends when the weekly window resets"));
        case "monthly":
          return resolve(msg("Sends when the monthly window resets"));
        default:
          return resolve(msg`Sends when the ${{ window: trigger.windowId }} window resets`);
      }
    case "headroom": {
      const percent = trigger.minRemainingPercent;
      switch (triggerWindowKind(trigger.windowId)) {
        case "session":
          return resolve(msg`Sends when >${{ percent }}% remains near 5-hour window reset`);
        case "weekly":
          return resolve(msg`Sends when >${{ percent }}% remains near weekly window reset`);
        case "monthly":
          return resolve(msg`Sends when >${{ percent }}% remains near monthly window reset`);
        default:
          return resolve(
            msg`Sends when >${{ percent }}% remains near ${{ window: trigger.windowId }} window reset`,
          );
      }
    }
    case "thread":
      return trigger.until === "settled"
        ? resolve(msg("Sends when another thread settles"))
        : resolve(msg("Sends when another thread finishes"));
    case "pace":
      return resolve(msg("Sends when usage is under pace"));
  }
}

function toDatetimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function initialChoiceForTrigger(
  trigger: QueuedMessageTrigger | undefined,
  hasUsageAccount: boolean,
  windowKinds: WindowKinds,
): TriggerChoice {
  if (trigger?.type === "thread") return "thread";
  if (trigger?.type === "pace") return "pace";
  if (!hasUsageAccount) return "at";
  if (!trigger) {
    if (windowKinds.session) return "session-reset";
    return windowKinds.weekly ? "weekly-reset" : "at";
  }
  switch (trigger.type) {
    case "at":
      return "at";
    case "headroom":
      return "headroom";
    case "window-reset":
      return isWeeklyTriggerWindow(trigger.windowId) ? "weekly-reset" : "session-reset";
  }
}

/**
 * Trigger picker shared by the composer's queue popover and the queued
 * message list's "Edit trigger" popover. Builds a `QueuedMessageTrigger`
 * and hands it back via `onConfirm`.
 */
export function QueuedMessageTriggerForm(props: {
  accounts: ReadonlyArray<UsageAccountView>;
  preferredInstanceId: string | null;
  initialTrigger?: QueuedMessageTrigger;
  /** The thread the message goes to. Without one, the form can't offer waiting on another. */
  thread?: { readonly environmentId: string; readonly threadId: string };
  confirmLabel: string;
  onConfirm: (trigger: QueuedMessageTrigger) => void;
}) {
  const { accounts, preferredInstanceId, initialTrigger, thread, confirmLabel, onConfirm } = props;
  const gt = useGT();

  const account = resolveQueuedMessageAccount(accounts, preferredInstanceId);
  const hasUsageAccount = account !== null;
  const windowKinds = account ? sendLaterWindowKinds(account) : NO_WINDOWS;

  // An edited trigger keeps its own option on offer even if its window has since gone away.
  const [initialChoice] = useState<TriggerChoice>(() =>
    initialChoiceForTrigger(initialTrigger, hasUsageAccount, windowKinds),
  );
  const [selectedChoice, setChoice] = useState<TriggerChoice>(initialChoice);
  const [awaitedThread, setAwaitedThread] = useState<ScopedThreadRef | null>(
    initialTrigger?.type === "thread" && thread
      ? scopeBlockerRef(EnvironmentId.make(thread.environmentId), initialTrigger)
      : null,
  );
  const [awaitedUntil, setAwaitedUntil] = useState<ThreadBlockUntil>(
    initialTrigger?.type === "thread" ? initialTrigger.until : "finished",
  );
  const [atValue, setAtValue] = useState<string>(() => {
    if (initialTrigger?.type === "at") {
      const parsed = new Date(initialTrigger.at);
      if (!Number.isNaN(parsed.getTime())) {
        return toDatetimeLocalValue(parsed);
      }
    }
    return toDatetimeLocalValue(new Date(Date.now() + 60 * 60 * 1000));
  });
  const [headroomPercent, setHeadroomPercent] = useState<string>(() =>
    initialTrigger?.type === "headroom"
      ? String(initialTrigger.minRemainingPercent)
      : String(DEFAULT_HEADROOM_PERCENT),
  );
  const [initialHeadroomWindow] = useState<HeadroomWindowChoice | null>(() => {
    if (initialTrigger?.type !== "headroom") return null;
    return isWeeklyTriggerWindow(initialTrigger.windowId) ? "weekly" : "session";
  });
  const headroomWindowOptions = (["session", "weekly"] as const).filter(
    (kind) => windowKinds[kind] || kind === initialHeadroomWindow,
  );
  const [selectedHeadroomWindow, setHeadroomWindow] = useState<HeadroomWindowChoice>(
    () => initialHeadroomWindow ?? (windowKinds.session ? "session" : "weekly"),
  );
  const headroomWindow = headroomWindowOptions.includes(selectedHeadroomWindow)
    ? selectedHeadroomWindow
    : (headroomWindowOptions[0] ?? selectedHeadroomWindow);

  const offers = (value: TriggerChoice, available: boolean) =>
    hasUsageAccount && (available || initialChoice === value);
  const choiceOptions: Array<{ value: TriggerChoice; label: string }> = [
    ...(offers("pace", hasUsageAccount)
      ? [{ value: "pace" as const, label: gt`When usage is under pace` }]
      : []),
    ...(offers("session-reset", windowKinds.session)
      ? [{ value: "session-reset" as const, label: gt`When the 5-hour window resets` }]
      : []),
    ...(offers("weekly-reset", windowKinds.weekly)
      ? [{ value: "weekly-reset" as const, label: gt`When the weekly window resets` }]
      : []),
    { value: "at" as const, label: gt`At a specific time` },
    ...(offers("headroom", headroomWindowOptions.length > 0)
      ? [{ value: "headroom" as const, label: gt`When headroom remains near a window reset` }]
      : []),
    ...(thread ? [{ value: "thread" as const, label: gt`When another thread is done` }] : []),
  ];
  // Limits refresh while the form is open; a choice whose window just went away falls back.
  const choice = choiceOptions.some((option) => option.value === selectedChoice)
    ? selectedChoice
    : "at";

  const parsedAtTime = Date.parse(atValue);
  const atInvalid = choice === "at" && (atValue.length === 0 || Number.isNaN(parsedAtTime));
  const parsedPercent = Number(headroomPercent);
  const percentInvalid =
    choice === "headroom" &&
    (!Number.isFinite(parsedPercent) || parsedPercent <= 0 || parsedPercent >= 100);
  const threadInvalid = choice === "thread" && awaitedThread === null;
  const confirmDisabled =
    atInvalid ||
    percentInvalid ||
    threadInvalid ||
    (!hasUsageAccount && choice !== "at" && choice !== "thread" && choice !== "pace");

  const confirm = () => {
    if (confirmDisabled) return;
    if (choice === "pace") {
      onConfirm({ type: "pace" });
      return;
    }
    if (choice === "at") {
      onConfirm({ type: "at", at: new Date(parsedAtTime).toISOString() });
      return;
    }
    if (choice === "thread") {
      if (awaitedThread !== null && thread) {
        onConfirm({
          type: "thread",
          threadId: awaitedThread.threadId,
          ...(awaitedThread.environmentId === thread.environmentId
            ? {}
            : { environmentId: awaitedThread.environmentId }),
          until: awaitedUntil,
        });
      }
      return;
    }
    if (account === null) return;
    const accountKey = account.instanceId;
    if (choice === "session-reset") {
      onConfirm({
        type: "window-reset",
        accountKey,
        windowId: accountWindowIdForKind(account, "session"),
      });
      return;
    }
    if (choice === "weekly-reset") {
      onConfirm({
        type: "window-reset",
        accountKey,
        windowId: accountWindowIdForKind(account, "weekly"),
      });
      return;
    }
    onConfirm({
      type: "headroom",
      accountKey,
      windowId: accountWindowIdForKind(account, headroomWindow),
      minRemainingPercent: Math.round(parsedPercent),
      leadMinutes: DEFAULT_HEADROOM_LEAD_MINUTES,
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="font-medium text-muted-foreground text-xs">
        <T>Send later</T>
      </div>
      <RadioGroup
        aria-label={gt`Send trigger`}
        value={choice}
        onValueChange={(value) => {
          const next = choiceOptions.find((option) => option.value === value);
          if (next) setChoice(next.value);
        }}
      >
        {choiceOptions.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
          >
            <Radio value={option.value} />
            {option.label}
          </label>
        ))}
      </RadioGroup>
      {choice === "at" ? (
        <label className="flex flex-col gap-1 text-muted-foreground text-xs">
          <T>Send at</T>
          <Input
            type="datetime-local"
            size="sm"
            value={atValue}
            onValueChange={(value) => setAtValue(value)}
          />
        </label>
      ) : null}
      {choice === "thread" && thread ? (
        <div className="flex flex-col gap-1.5">
          <AwaitedThreadPicker target={thread} value={awaitedThread} onChange={setAwaitedThread} />
          <AwaitedUntilToggle value={awaitedUntil} onChange={setAwaitedUntil} />
        </div>
      ) : null}
      {choice === "headroom" ? (
        <div className="flex flex-col gap-1.5">
          <label className="flex items-center gap-2 text-muted-foreground text-xs">
            <span className="whitespace-nowrap">
              <T>More than</T>
            </span>
            <Input
              type="number"
              size="sm"
              min={1}
              max={99}
              className="w-16"
              value={headroomPercent}
              onValueChange={(value) => setHeadroomPercent(value)}
            />
            <span className="whitespace-nowrap">
              <T>% remaining</T>
            </span>
          </label>
          <ToggleGroup
            aria-label={gt`Headroom window`}
            className="w-full *:flex-1"
            value={[headroomWindow]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "session" || value === "weekly") setHeadroomWindow(value);
            }}
          >
            {headroomWindowOptions.includes("session") ? (
              <Toggle value="session">
                <T>5-hour window</T>
              </Toggle>
            ) : null}
            {headroomWindowOptions.includes("weekly") ? (
              <Toggle value="weekly">
                <T>Weekly window</T>
              </Toggle>
            ) : null}
          </ToggleGroup>
          <div className="text-2xs text-muted-foreground/70">
            <T>
              Sends within <Var>{DEFAULT_HEADROOM_LEAD_MINUTES}</Var> minutes of the window reset.
            </T>
          </div>
        </div>
      ) : null}
      <Button
        size="sm"
        type="button"
        className="self-end"
        disabled={confirmDisabled}
        onClick={confirm}
      >
        {confirmLabel}
      </Button>
    </div>
  );
}
