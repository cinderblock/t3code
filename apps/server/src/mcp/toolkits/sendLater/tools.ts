import {
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ThreadBlockUntil } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  QueuedMessageId,
  QueuedMessageStatus,
  QueuedMessageTrigger,
} from "@t3tools/contracts/queuedMessage";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as QueuedMessageService from "../../../queue/QueuedMessageService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const SendLaterEntry = Schema.Struct({
  id: QueuedMessageId,
  threadId: ThreadId,
  text: Schema.String,
  truncated: Schema.Boolean,
  trigger: QueuedMessageTrigger,
  status: QueuedMessageStatus,
  failureDetail: Schema.NullOr(Schema.String),
  heldForUsagePaceSince: Schema.optional(IsoDateTime),
});

const ScheduledEntry = Schema.Struct({
  ...SendLaterEntry.fields,
  alreadyPending: Schema.optional(Schema.Array(SendLaterEntry)),
});

const SendLaterTool = Tool.make("t3_send_later", {
  description:
    "Send one message into a thread later, once, when the user asks to send something at a time or when their usage resets, or when another thread is done. Omit `threadId` for this thread. schedule: `text`, plus `at`, `windowReset`, or `afterThread` with `until` (and `afterEnvironmentId` for a thread on a linked machine). It returns `alreadyPending`, the thread's other unsent messages: cancel any the new one replaces. list: messages not sent yet, and failed ones; `heldForUsagePaceSince` marks one that is due but held until usage is back on pace. Timed messages held together arrive as one turn. cancel: by `id`. For repeating work use schedule_task. For follow-ups behind the current run use t3_queue.",
  parameters: Schema.Struct({
    action: Schema.Literals(["schedule", "list", "cancel"]),
    threadId: Schema.optional(ThreadId),
    text: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100000))),
    at: Schema.optional(
      IsoDateTime.annotate({ description: "When to send, with a UTC offset. Must be future." }),
    ),
    windowReset: Schema.optional(
      Schema.Literals(["session", "weekly"]).annotate({
        description: "Send when this usage window resets. session is the 5-hour window.",
      }),
    ),
    afterThread: Schema.optional(
      ThreadId.annotate({ description: "Send when this other thread is done." }),
    ),
    afterEnvironmentId: Schema.optional(
      EnvironmentId.annotate({
        description: "With afterThread, when it is in a linked environment. Omit for this one.",
      }),
    ),
    until: Schema.optional(
      ThreadBlockUntil.annotate({
        description:
          "With afterThread. finished: it stops working. settled: the user is done with it.",
      }),
    ),
    id: Schema.optional(QueuedMessageId),
  }),
  success: Schema.Union([Schema.Struct({ items: Schema.Array(SendLaterEntry) }), ScheduledEntry]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    QueuedMessageService.QueuedMessageService,
    SecureRandom.SecureRandom,
  ],
}).annotate(Tool.Destructive, true);

export const SendLaterToolkit = Toolkit.make(SendLaterTool);
