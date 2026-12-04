import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, QueuedMessage, ServerProvider, ThreadId } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { evaluateUsagePaceGate, type UsagePaceGateDecision } from "@t3tools/shared/usagePaceGate";
import { ArrowUpIcon, BanIcon, CircleAlertIcon, ClockIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { queuedMessagesAtom, usageAccountsAtom, usageEnvironment } from "../../state/quota";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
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
        msg("{count, plural, one {{count} attachment} other {{count} attachments}}", { count }),
      )}`;
}

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function describePendingMessage(
  message: QueuedMessage,
  paceDecision: UsagePaceGateDecision,
  resolve: MessageResolver,
): string {
  if (message.trigger.type === "pace") {
    if (paceDecision.status === "hold") {
      if (paceDecision.reason === "over-pace") {
        return resolve(
          msg("Waiting for {window} usage to fall under pace ({used}% vs {allowed}% allowed)", {
            window: paceDecision.blockingWindow.label,
            used: Math.round(paceDecision.blockingWindow.usedPercent),
            allowed: Math.round(paceDecision.blockingWindow.allowedPercent),
          }),
        );
      }
      return resolve(msg("Waiting for fresh usage limits before sending"));
    }
    return resolve(msg("Waiting for usage pace cooldown before sending"));
  }
  const base =
    message.origin === "cap-hit-auto"
      ? resolve(
          msg("Queued after a usage cap hit: {trigger}", {
            trigger: describeQueuedMessageTrigger(message.trigger, resolve),
          }),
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
 * retarget their trigger, or go back to the composer. Failed rows, and cancelled rows nobody took
 * back such as an agent's cancel, can go back to the composer or be dismissed.
 */
export const QueuedMessagesPanel = memo(function QueuedMessagesPanel(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onTakeBack: (message: QueuedMessage) => Promise<void>;
  className?: string;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const messages = useMessages();
  const queuedMessages = useAtomValue(queuedMessagesAtom(environmentId));
  const usageAccounts = useAtomValue(usageAccountsAtom(environmentId));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS;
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
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  // Attachments download before the cancel, so a click can take a while to land.
  const [takingBackMessageId, setTakingBackMessageId] = useState<string | null>(null);
  const [sendingNowMessageId, setSendingNowMessageId] = useState<string | null>(null);
  const takeBack = useStableCallback((message: QueuedMessage) => {
    if (takingBackMessageId !== null || sendingNowMessageId !== null) return;
    setTakingBackMessageId(message.id);
    void props.onTakeBack(message).finally(() => setTakingBackMessageId(null));
  });
  const sendNow = useStableCallback((message: QueuedMessage) => {
    if (takingBackMessageId !== null || sendingNowMessageId !== null) return;
    setSendingNowMessageId(message.id);
    void sendNowQueuedMessage({ environmentId, input: { id: message.id } }).finally(() =>
      setSendingNowMessageId(null),
    );
  });

  const nowMinute = useNowMinute();
  const threadQueuedMessages = panelQueuedMessages(
    queuedMessages,
    props.threadId,
    takingBackMessageId,
  );

  if (threadQueuedMessages.length === 0) {
    return null;
  }

  const busy = takingBackMessageId !== null || sendingNowMessageId !== null;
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
        description: `${message.cancelledBy === "agent" ? gt("Cancelled by an agent") : gt("Cancelled", { $context: "queued message state" })}${describeAttachments(message, messages)}`,
        actions: (
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => takeBack(message)}>
            <T>Restore</T>
          </Button>
        ),
        dismissLabel: gt("Dismiss cancelled queued message"),
        ...(busy ? {} : { onDismiss: () => dismiss(message) }),
      };
    }
    if (message.status === "failed") {
      return {
        ...base,
        variant: "error",
        icon: <CircleAlertIcon className="text-destructive" />,
        description: `${gt("Failed to send")}${describeAttachments(message, messages)}${message.failureDetail ? `: ${message.failureDetail}` : ""}`,
        actions: (
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => takeBack(message)}>
            <T>Edit message</T>
          </Button>
        ),
        dismissLabel: gt("Dismiss failed queued message"),
        ...(busy ? {} : { onDismiss: () => dismiss(message) }),
      };
    }
    const paceDecision = evaluateUsagePaceGate({
      providers,
      instanceId:
        message.sendContext.modelSelection?.instanceId ??
        thread?.runtime?.providerInstanceId ??
        thread?.modelSelection.instanceId ??
        null,
      model: message.sendContext.modelSelection?.model ?? thread?.modelSelection.model ?? null,
      priority: thread?.priority ?? null,
      nowMs,
      settings,
      pace: { restartsOnReset: settings.usagePaceRestartsOnReset },
    });
    return {
      ...base,
      variant: "default",
      icon: <ClockIcon />,
      description: `${describePendingMessage(message, paceDecision, messages)}${describeAttachments(message, messages)}`,
      actions:
        message.status === "sending" || sendingNowMessageId === message.id ? (
          // Claimed by the server: the turn is starting, so there is nothing left to
          // edit or cancel. The row disappears once the send settles.
          <span className="text-muted-foreground">
            <T>Sending…</T>
          </span>
        ) : (
          <>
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
                  confirmLabel={gt("Save trigger")}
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
