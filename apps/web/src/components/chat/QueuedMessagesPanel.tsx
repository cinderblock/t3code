import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { queuedMessageShelf } from "@t3tools/client-runtime/state/quota";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { QueuedMessage } from "@t3tools/contracts/queuedMessage";
import type { ServerProvider } from "@t3tools/contracts/server";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { evaluateUsagePaceGate, type UsagePaceGateDecision } from "@t3tools/shared/usagePaceGate";
import { ArrowUpIcon, BanIcon, CircleAlertIcon, ClockIcon, RotateCwIcon } from "lucide-react";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { useThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { queuedMessagesAtom, usageAccountsAtom, usageEnvironment } from "../../state/quota";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { RefreshIcon } from "../ui/refresh-icon";
import { hasProviderSetup } from "./ProviderStatusBanner";
import {
  describeQueuedMessageTrigger,
  QueuedMessageTriggerForm,
} from "./QueuedMessageTriggerPicker";
import { isRestorable, panelQueuedMessages } from "./queuedMessageRestore";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";

/** Prompts hold context as link markup; a row shows the label a chip would. */
function previewText(message: QueuedMessage): string {
  return replaceComposerContextReferences(message.text, (reference) => reference.label);
}

function describeAttachments(message: QueuedMessage, resolve: MessageResolver): string {
  const count = message.attachments?.length ?? 0;
  return count === 0
    ? ""
    : ` · ${resolve(
        msg`${plural({ count }, { one: part`${{ count }} attachment`, other: part`${{ count }} attachments` })}`,
      )}`;
}

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function describePendingMessage(
  message: QueuedMessage,
  paceDecision: UsagePaceGateDecision,
  providerName: string | null,
  resolve: MessageResolver,
): string {
  if (paceDecision.status === "hold" && paceDecision.reason === "provider-unauthenticated") {
    if (message.trigger.type === "pace") {
      return providerName
        ? resolve(msg`Paused: ${{ provider: providerName }} is signed out. Sign in to resume.`)
        : resolve(msg("Paused: provider is signed out. Sign in to resume."));
    }
    const base = describeQueuedMessageTrigger(message.trigger, resolve);
    const suffix = providerName
      ? resolve(msg`paused (${{ provider: providerName }} is signed out)`)
      : resolve(msg("paused (provider is signed out)"));
    return `${base} · ${suffix}`;
  }
  if (paceDecision.status === "hold" && paceDecision.reason === "provider-unavailable") {
    if (message.trigger.type === "pace") {
      return providerName
        ? resolve(
            msg`Paused: ${{ provider: providerName }} is unavailable. Will resume when ready.`,
          )
        : resolve(msg("Paused: provider is unavailable. Will resume when ready."));
    }
    const base = describeQueuedMessageTrigger(message.trigger, resolve);
    const suffix = providerName
      ? resolve(msg`paused (${{ provider: providerName }} is unavailable)`)
      : resolve(msg("paused (provider is unavailable)"));
    return `${base} · ${suffix}`;
  }
  if (message.trigger.type === "pace") {
    if (paceDecision.status === "hold") {
      if (paceDecision.reason === "over-pace") {
        return resolve(
          msg`Waiting for ${{ window: paceDecision.blockingWindow.label }} usage to fall under pace (${{ used: Math.round(paceDecision.blockingWindow.usedPercent) }}% vs ${{ allowed: Math.round(paceDecision.blockingWindow.allowedPercent) }}% allowed)`,
        );
      }
      return resolve(msg("Waiting for fresh usage limits before sending"));
    }
    return resolve(msg("Waiting for usage pace cooldown before sending"));
  }
  const base =
    message.origin === "cap-hit-auto"
      ? resolve(
          msg`Queued after a usage cap hit: ${{ trigger: describeQueuedMessageTrigger(message.trigger, resolve) }}`,
        )
      : describeQueuedMessageTrigger(message.trigger, resolve);
  if (paceDecision.status !== "hold") return base;
  const suffix =
    paceDecision.reason === "over-pace"
      ? resolve(msg("held by usage pace"))
      : resolve(msg("waiting for usage limits"));
  return `${base} · ${suffix}`;
}

/**
 * Rows above the composer for the active thread's queued messages. Pending rows can send now,
 * retarget their trigger, or go back to the composer. One with its own send time asks before it
 * goes early. Failed rows, and cancelled rows nobody took
 * back such as an agent's cancel, can requeue, send now, go back to the composer, or be dismissed.
 */
export const QueuedMessagesPanel = memo(function QueuedMessagesPanel(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onTakeBack: (message: QueuedMessage) => Promise<void>;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  className?: string;
}) {
  const { environmentId, onOpenProviderSetup } = props;
  const gt = useGT();
  const messages = useMessages();
  const queuedMessages = useAtomValue(queuedMessagesAtom(environmentId));
  const usageAccounts = useAtomValue(usageAccountsAtom(environmentId));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS;
  const canRefreshProviders = useAtomValue(
    serverEnvironment.refreshProviders.permissionAtom(environmentId),
  );
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const settings = useEnvironmentSettings(environmentId);
  const thread = useThreadShell(scopeThreadRef(environmentId, props.threadId));
  const updateQueuedMessage = useAtomCommand(
    usageEnvironment.updateQueuedMessage,
    "queued message update",
  );
  const discardQueuedMessage = useAtomCommand(
    usageEnvironment.discardQueuedMessage,
    "queued message dismiss",
  );
  const sendNowQueuedMessage = useAtomCommand(
    usageEnvironment.sendNowQueuedMessage,
    "queued message send now",
  );
  const requeueQueuedMessage = useAtomCommand(
    usageEnvironment.requeueQueuedMessage,
    "queued message requeue",
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    label: "Refresh provider status",
  });
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  // Attachments download before the cancel, so a click can take a while to land.
  const [takingBackMessageId, setTakingBackMessageId] = useState<string | null>(null);
  const [sendingNowMessageId, setSendingNowMessageId] = useState<string | null>(null);
  const [confirmingEarlyMessageId, setConfirmingEarlyMessageId] = useState<string | null>(null);
  const [requeueingMessageId, setRequeueingMessageId] = useState<string | null>(null);
  const [refreshingInstanceId, setRefreshingInstanceId] = useState<ProviderInstanceId | null>(null);
  const takeBack = useStableCallback((message: QueuedMessage) => {
    if (
      takingBackMessageId !== null ||
      sendingNowMessageId !== null ||
      requeueingMessageId !== null
    )
      return;
    setTakingBackMessageId(message.id);
    void props.onTakeBack(message).finally(() => setTakingBackMessageId(null));
  });
  const sendNow = useStableCallback((message: QueuedMessage) => {
    if (
      takingBackMessageId !== null ||
      sendingNowMessageId !== null ||
      requeueingMessageId !== null
    )
      return;
    setConfirmingEarlyMessageId(null);
    setSendingNowMessageId(message.id);
    void sendNowQueuedMessage({ environmentId, input: { id: message.id } }).finally(() =>
      setSendingNowMessageId(null),
    );
  });
  const requeue = useStableCallback((message: QueuedMessage) => {
    if (
      takingBackMessageId !== null ||
      sendingNowMessageId !== null ||
      requeueingMessageId !== null
    )
      return;
    setRequeueingMessageId(message.id);
    void requeueQueuedMessage({ environmentId, input: { id: message.id } }).finally(() =>
      setRequeueingMessageId(null),
    );
  });
  const refreshProvider = useStableCallback(
    (instanceId: ProviderInstanceId, limitsOnly: boolean) => {
      if (!canRefreshProviders || refreshingInstanceId !== null) return;
      setRefreshingInstanceId(instanceId);
      void refreshProviders({
        environmentId,
        input: limitsOnly
          ? { instanceId, limitsOnly: true, fresh: true }
          : { instanceId, refreshModels: true },
      }).finally(() => setRefreshingInstanceId(null));
    },
  );

  const nowMinute = useNowMinute();
  const threadQueuedMessages = panelQueuedMessages(
    queuedMessages,
    props.threadId,
    takingBackMessageId,
  );

  if (threadQueuedMessages.length === 0) {
    return null;
  }

  const busy =
    takingBackMessageId !== null || sendingNowMessageId !== null || requeueingMessageId !== null;
  const nowMs = Date.parse(`${nowMinute}:00Z`);
  const dismiss = (message: QueuedMessage) =>
    void discardQueuedMessage({ environmentId, input: { id: message.id } });
  const items = threadQueuedMessages.map((message): ComposerBannerStackItem => {
    const base = { id: message.id, title: previewText(message) };
    if (isRestorable(message)) {
      return {
        ...base,
        variant: "default",
        icon: <BanIcon />,
        description: `${message.cancelledBy === "agent" ? gt`Cancelled by an agent` : gt({ context: "queued message state" })`Cancelled`}${describeAttachments(message, messages)}`,
        actions: (
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => takeBack(message)}>
            <T>Restore</T>
          </Button>
        ),
        dismissLabel: gt`Dismiss cancelled queued message`,
        ...(busy ? {} : { onDismiss: () => dismiss(message) }),
      };
    }
    if (message.status === "failed") {
      return {
        ...base,
        variant: "error",
        icon: <CircleAlertIcon className="text-destructive" />,
        description: `${gt`Failed to send`}${describeAttachments(message, messages)}${message.failureDetail ? `: ${message.failureDetail}` : ""}`,
        actions: (
          <>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => requeue(message)}
            >
              <RotateCwIcon />
              <T>Re-queue</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => sendNow(message)}
            >
              <ArrowUpIcon />
              <T>Send now</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => takeBack(message)}
            >
              <T>Edit message</T>
            </Button>
          </>
        ),
        dismissLabel: gt`Dismiss failed queued message`,
        ...(busy ? {} : { onDismiss: () => dismiss(message) }),
      };
    }
    const targetInstanceId =
      message.sendContext.modelSelection?.instanceId ??
      thread?.runtime?.providerInstanceId ??
      thread?.modelSelection.instanceId ??
      null;
    const provider =
      targetInstanceId === null
        ? null
        : (providers.find((candidate) => candidate.instanceId === targetInstanceId) ?? null);
    const providerName =
      provider === null
        ? null
        : provider.displayName?.trim() || formatProviderDriverKindLabel(provider.driver);
    const paceDecision = evaluateUsagePaceGate({
      providers,
      instanceId: targetInstanceId,
      model: message.sendContext.modelSelection?.model ?? thread?.modelSelection.model ?? null,
      priority: thread?.priority ?? null,
      nowMs,
      settings,
    });
    const isProviderPaused =
      paceDecision.status === "hold" &&
      (paceDecision.reason === "provider-unauthenticated" ||
        paceDecision.reason === "provider-unavailable");
    const isUsageCheckPending =
      paceDecision.status === "hold" &&
      (paceDecision.reason === "usage-unavailable" || paceDecision.reason === "usage-stale");
    const canSignIn =
      paceDecision.status === "hold" &&
      paceDecision.reason === "provider-unauthenticated" &&
      provider !== null &&
      canManageProviders &&
      onOpenProviderSetup !== undefined &&
      hasProviderSetup(provider);
    return {
      ...base,
      variant: isProviderPaused ? "warning" : "default",
      icon: isProviderPaused ? (
        <CircleAlertIcon className="text-warning-foreground" />
      ) : (
        <ClockIcon />
      ),
      description: `${describePendingMessage(message, paceDecision, providerName, messages)}${describeAttachments(message, messages)}`,
      actions:
        message.status === "sending" || sendingNowMessageId === message.id ? (
          // Claimed by the server: the turn is starting, so there is nothing left to
          // edit or cancel. The row disappears once the send settles.
          <span className="text-muted-foreground">
            <T>Sending…</T>
          </span>
        ) : confirmingEarlyMessageId === message.id &&
          queuedMessageShelf(message) === "scheduled" ? (
          // Keep scheduled comes first, so a second click where Send now was changes nothing.
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmingEarlyMessageId(null)}
            >
              <T>Keep scheduled</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => sendNow(message)}
            >
              <ArrowUpIcon />
              <T>Send early</T>
            </Button>
          </>
        ) : (
          <>
            {canSignIn && provider !== null ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => onOpenProviderSetup(provider.instanceId)}
              >
                <T>Sign in</T>
              </Button>
            ) : null}
            {(isProviderPaused || isUsageCheckPending) &&
            provider !== null &&
            canRefreshProviders ? (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy || refreshingInstanceId === provider.instanceId}
                onClick={() => refreshProvider(provider.instanceId, isUsageCheckPending)}
              >
                <RefreshIcon size="xs" refreshing={refreshingInstanceId === provider.instanceId} />
                <T>Refresh</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() =>
                queuedMessageShelf(message) === "scheduled"
                  ? setConfirmingEarlyMessageId(message.id)
                  : sendNow(message)
              }
            >
              <ArrowUpIcon />
              <T>Send now</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => takeBack(message)}
            >
              <T>Edit message</T>
            </Button>
            <Popover
              open={editingMessageId === message.id}
              onOpenChange={(open) => setEditingMessageId(open ? message.id : null)}
            >
              <PopoverTrigger render={<Button size="xs" variant="ghost-muted" />}>
                <T>Edit trigger</T>
              </PopoverTrigger>
              <PopoverPopup side="top" align="end" className="w-72 max-w-none">
                <QueuedMessageTriggerForm
                  accounts={usageAccounts}
                  preferredInstanceId={message.sendContext.modelSelection?.instanceId ?? null}
                  initialTrigger={message.trigger}
                  thread={{ environmentId, threadId: message.threadId }}
                  confirmLabel={gt`Save trigger`}
                  onConfirm={(trigger) => {
                    setEditingMessageId(null);
                    void updateQueuedMessage({
                      environmentId,
                      input: { id: message.id, trigger },
                    });
                  }}
                />
              </PopoverPopup>
            </Popover>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => takeBack(message)}
            >
              <T>Cancel</T>
            </Button>
          </>
        ),
    };
  });

  return (
    <div
      className={cn(
        "mx-auto mb-2 flex max-w-(--chat-content-max-width) flex-col gap-1.5",
        props.className,
      )}
    >
      <ComposerBannerStack items={items} detached />
    </div>
  );
});
